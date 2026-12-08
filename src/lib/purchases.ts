import { writeAudit } from './audit';
import { withTenant } from './db';
import { receiveStock } from './stock';

export class PurchaseError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'PurchaseError';
    this.status = status;
  }
}

export type PurchaseOrderRow = {
  id: string;
  number: string;
  supplier_name: string;
  status: string;
  total: string;
  ordered_at: string | null;
  received_at: string | null;
  created_at: string;
  item_count: number;
};

export async function listPurchaseOrders(
  tenantId: string,
  userId: string,
  limit = 50,
): Promise<PurchaseOrderRow[]> {
  return withTenant({ tenantId, userId }, async (client) => {
    const { rows } = await client.query<PurchaseOrderRow>(
      `SELECT o.id, o.number, s.name AS supplier_name, o.status,
              o.total::text, o.ordered_at, o.received_at, o.created_at,
              (SELECT count(*) FROM purchase_order_items i
                WHERE i.purchase_order_id = o.id)::int AS item_count
         FROM purchase_orders o
         JOIN suppliers s ON s.id = o.supplier_id
        ORDER BY o.created_at DESC
        LIMIT $1`,
      [Math.min(Math.max(limit, 1), 200)],
    );
    return rows;
  });
}

export type PurchaseItemRow = {
  id: string;
  product_id: string;
  product_name: string;
  quantity: string;
  unit_cost: string;
  batch_number: string | null;
  expiry_date: string | null;
};

export type PurchaseOrderDetail = {
  order: {
    id: string;
    number: string;
    status: string;
    total: string;
    notes: string | null;
    ordered_at: string | null;
    received_at: string | null;
    created_at: string;
    supplier_name: string;
    supplier_id: string;
  };
  items: PurchaseItemRow[];
};

export async function getPurchaseOrder(
  tenantId: string,
  userId: string,
  orderId: string,
): Promise<PurchaseOrderDetail | null> {
  return withTenant({ tenantId, userId }, async (client) => {
    const order = await client.query<PurchaseOrderDetail['order']>(
      `SELECT o.id, o.number, o.status, o.total::text, o.notes,
              o.ordered_at, o.received_at, o.created_at,
              s.name AS supplier_name, o.supplier_id
         FROM purchase_orders o
         JOIN suppliers s ON s.id = o.supplier_id
        WHERE o.id = $1`,
      [orderId],
    );

    if (order.rowCount === 0) return null;

    const items = await client.query<PurchaseItemRow>(
      `SELECT i.id, i.product_id, p.name AS product_name,
              i.quantity::text, i.unit_cost::text, i.batch_number,
              to_char(i.expiry_date, 'YYYY-MM-DD') AS expiry_date
         FROM purchase_order_items i
         JOIN products p ON p.id = i.product_id
        WHERE i.purchase_order_id = $1
        ORDER BY p.name ASC`,
      [orderId],
    );

    return { order: order.rows[0], items: items.rows };
  });
}

export type PurchaseItemInput = {
  productId: string;
  quantity: number;
  unitCost: number;
  batchNumber?: string | null;
  expiryDate?: string | null;
};

export type CreatePurchaseInput = {
  tenantId: string;
  userId: string;
  supplierId: string;
  notes?: string | null;
  items: PurchaseItemInput[];
};

export async function createPurchaseOrder(
  input: CreatePurchaseInput,
): Promise<{ id: string; number: string; total: string }> {
  if (input.items.length === 0) {
    throw new PurchaseError('A encomenda não tem linhas.', 400);
  }

  for (const item of input.items) {
    if (!Number.isFinite(item.quantity) || item.quantity <= 0) {
      throw new PurchaseError('Quantidade inválida numa linha.', 400);
    }
    if (!Number.isFinite(item.unitCost) || item.unitCost < 0) {
      throw new PurchaseError('Custo inválido numa linha.', 400);
    }
    if (item.expiryDate && !/^\d{4}-\d{2}-\d{2}$/.test(item.expiryDate)) {
      throw new PurchaseError('Data de validade inválida.', 400);
    }
  }

  const total = input.items.reduce(
    (sum, item) => sum + item.quantity * item.unitCost,
    0,
  );

  const order = await withTenant(
    { tenantId: input.tenantId, userId: input.userId },
    async (client) => {
      const supplier = await client.query(
        'SELECT 1 FROM suppliers WHERE id = $1 AND is_active',
        [input.supplierId],
      );

      if (supplier.rowCount === 0) {
        throw new PurchaseError('Fornecedor inexistente ou inativo.', 404);
      }

      const sequence = await client.query<{ number: string }>(
        `SELECT app.next_document_number($1, 'purchase_order', 'OC',
                 extract(year FROM now())::int)::text AS number`,
        [input.tenantId],
      );

      const year = new Date().getFullYear();
      const number = `OC-${year}/${sequence.rows[0].number}`;

      const created = await client.query<{ id: string }>(
        `INSERT INTO purchase_orders
           (tenant_id, supplier_id, number, status, ordered_at, total, notes,
            created_by)
         VALUES ($1, $2, $3, 'ordered', now(), $4, $5, $6)
         RETURNING id`,
        [
          input.tenantId,
          input.supplierId,
          number,
          total.toFixed(2),
          input.notes?.trim() || null,
          input.userId,
        ],
      );

      const orderId = created.rows[0].id;

      for (const item of input.items) {
        const product = await client.query(
          'SELECT 1 FROM products WHERE id = $1',
          [item.productId],
        );

        if (product.rowCount === 0) {
          throw new PurchaseError('Produto inexistente na encomenda.', 404);
        }

        await client.query(
          `INSERT INTO purchase_order_items
             (tenant_id, purchase_order_id, product_id, quantity, unit_cost,
              batch_number, expiry_date)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            input.tenantId,
            orderId,
            item.productId,
            item.quantity,
            item.unitCost,
            item.batchNumber?.trim() || null,
            item.expiryDate ?? null,
          ],
        );
      }

      return { id: orderId, number, total: total.toFixed(2) };
    },
  );

  await writeAudit({
    tenantId: input.tenantId,
    actorUserId: input.userId,
    action: 'purchase.created',
    entity: 'purchase_order',
    entityId: order.id,
    after: { number: order.number, total: order.total, lines: input.items.length },
  });

  return order;
}

export type ReceivePurchaseInput = {
  tenantId: string;
  userId: string;
  orderId: string;
};

export async function receivePurchaseOrder(
  input: ReceivePurchaseInput,
): Promise<{ received: number; number: string }> {
  const detail = await getPurchaseOrder(
    input.tenantId,
    input.userId,
    input.orderId,
  );

  if (!detail) {
    throw new PurchaseError('Encomenda inexistente.', 404);
  }

  if (detail.order.status === 'received') {
    throw new PurchaseError('A encomenda já foi recebida.', 409);
  }

  if (detail.order.status === 'cancelled') {
    throw new PurchaseError('A encomenda está anulada.', 409);
  }

  let received = 0;

  for (const item of detail.items) {
    await receiveStock({
      tenantId: input.tenantId,
      userId: input.userId,
      productId: item.product_id,
      batchNumber: item.batch_number ?? `OC-${detail.order.number}`,
      expiryDate: item.expiry_date,
      quantity: Number(item.quantity),
      costPrice: Number(item.unit_cost),
      supplierId: detail.order.supplier_id,
    });
    received += 1;
  }

  await withTenant(
    { tenantId: input.tenantId, userId: input.userId },
    async (client) => {
      await client.query(
        `UPDATE purchase_orders
            SET status = 'received', received_at = now()
          WHERE id = $1`,
        [input.orderId],
      );
    },
  );

  await writeAudit({
    tenantId: input.tenantId,
    actorUserId: input.userId,
    action: 'purchase.received',
    entity: 'purchase_order',
    entityId: input.orderId,
    after: { number: detail.order.number, lines: received },
  });

  return { received, number: detail.order.number };
}

export async function cancelPurchaseOrder(
  tenantId: string,
  userId: string,
  orderId: string,
): Promise<void> {
  await withTenant({ tenantId, userId }, async (client) => {
    const result = await client.query(
      `UPDATE purchase_orders
          SET status = 'cancelled'
        WHERE id = $1
          AND status IN ('draft', 'ordered')`,
      [orderId],
    );

    if (result.rowCount === 0) {
      throw new PurchaseError('A encomenda não pode ser anulada.', 409);
    }
  });

  await writeAudit({
    tenantId,
    actorUserId: userId,
    action: 'purchase.cancelled',
    entity: 'purchase_order',
    entityId: orderId,
  });
}
