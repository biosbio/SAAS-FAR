import { writeAuditOrThrow } from './audit';
import { withTenant } from './db';
import { can } from './rbac';
import { receiveStockWithClient, StockError } from './stock';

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
  received_quantity: string | null;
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
              i.quantity::text, i.received_quantity::text,
              i.unit_cost::text, i.batch_number,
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
    if (
      item.expiryDate &&
      item.expiryDate < new Date().toISOString().slice(0, 10)
    ) {
      throw new PurchaseError(
        'Não é possível encomendar um lote já expirado.',
        400,
      );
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

  await writeAuditOrThrow({
    tenantId: input.tenantId,
    actorUserId: input.userId,
    action: 'purchase.created',
    entity: 'purchase_order',
    entityId: order.id,
    after: { number: order.number, total: order.total, lines: input.items.length },
  });

  return order;
}

export type ReceiveLineInput = {
  /** Linha da encomenda; ou productId se for único na encomenda. */
  itemId?: string | null;
  productId?: string | null;
  /** Quantidade realmente contada na entrega desta receção. */
  receivedQuantity: number;
};

export type ReceivePurchaseInput = {
  tenantId: string;
  userId: string;
  /** Papel de quem recebe — excesso/fecho em falta exige gerente/admin. */
  role: string;
  orderId: string;
  lines?: ReceiveLineInput[] | null;
  discrepancyReason?: string | null;
  /** Fechar a encomenda mesmo com falta (exige gerente/admin + motivo). */
  finalReceipt?: boolean;
};

/**
 * Divergência de uma linha face ao que falta receber. Exportado p/ teste.
 */
export function receiveLineDiscrepancy(
  ordered: number,
  alreadyReceived: number,
  countedNow: number,
): 'short' | 'over' | null {
  const remaining = Math.round((ordered - alreadyReceived) * 1000) / 1000;
  if (countedNow < remaining - 0.0005) return 'short';
  if (countedNow > remaining + 0.0005) return 'over';
  return null;
}

/**
 * Receção com contagem por linha (33): entra no stock só o que foi
 * contado, nunca automaticamente o encomendado. Falta fica parcial
 * (pode receber o resto depois); divergência exige motivo; excesso e
 * fecho com falta exigem gerente/administrador.
 */
export async function receivePurchaseOrder(
  input: ReceivePurchaseInput,
): Promise<{
  received: number;
  number: string;
  status: string;
  discrepancies: Array<{
    itemId: string;
    ordered: number;
    receivedTotal: number;
    kind: 'short' | 'over';
  }>;
}> {
  const result = await withTenant(
    { tenantId: input.tenantId, userId: input.userId },
    async (client) => {
      const order = await client.query<{
        number: string;
        status: string;
        supplier_id: string;
      }>(
        `SELECT number, status, supplier_id
           FROM purchase_orders
          WHERE id = $1
          FOR UPDATE`,
        [input.orderId],
      );

      if (order.rowCount === 0) {
        throw new PurchaseError('Encomenda inexistente.', 404);
      }

      const { number, status, supplier_id: supplierId } = order.rows[0];

      if (status === 'received') {
        throw new PurchaseError('A encomenda já foi recebida.', 409);
      }
      if (status === 'cancelled') {
        throw new PurchaseError('A encomenda está anulada.', 409);
      }

      if (!input.lines || input.lines.length === 0) {
        throw new PurchaseError(
          'Indique a quantidade contada de cada linha da encomenda.',
          400,
        );
      }

      const items = await client.query<{
        id: string;
        product_id: string;
        quantity: string;
        received_quantity: string | null;
        unit_cost: string;
        batch_number: string | null;
        expiry_date: string | null;
      }>(
        `SELECT id, product_id, quantity::text,
                received_quantity::text, unit_cost::text, batch_number,
                to_char(expiry_date, 'YYYY-MM-DD') AS expiry_date
           FROM purchase_order_items
          WHERE purchase_order_id = $1
          FOR UPDATE`,
        [input.orderId],
      );

      // Resolver linhas contadas -> itens, sem duplicados nem omissões.
      const countedByItem = new Map<string, number>();
      for (const line of input.lines) {
        if (
          !Number.isFinite(line.receivedQuantity) ||
          line.receivedQuantity < 0
        ) {
          throw new PurchaseError('Quantidade contada inválida.', 400);
        }
        let item = line.itemId
          ? items.rows.find((row) => row.id === line.itemId)
          : undefined;
        if (!item && line.productId) {
          const matches = items.rows.filter(
            (row) => row.product_id === line.productId,
          );
          if (matches.length > 1) {
            throw new PurchaseError(
              'Produto repetido na encomenda: indique a linha (itemId) contada.',
              400,
            );
          }
          item = matches[0];
        }
        if (!item) {
          throw new PurchaseError('Linha contada não pertence à encomenda.', 400);
        }
        if (countedByItem.has(item.id)) {
          throw new PurchaseError('Linha contada duas vezes.', 400);
        }
        countedByItem.set(item.id, line.receivedQuantity);
      }
      if (countedByItem.size !== items.rows.length) {
        throw new PurchaseError(
          'Conte todas as linhas da encomenda (zero se não veio).',
          400,
        );
      }

      const discrepancies: Array<{
        itemId: string;
        ordered: number;
        receivedTotal: number;
        kind: 'short' | 'over';
      }> = [];
      let anyShort = false;
      let anyOver = false;

      for (const item of items.rows) {
        const ordered = Number(item.quantity);
        const already = Number(item.received_quantity ?? 0);
        const countedNow = countedByItem.get(item.id)!;
        const kind = receiveLineDiscrepancy(ordered, already, countedNow);
        if (kind) {
          discrepancies.push({
            itemId: item.id,
            ordered,
            receivedTotal: Math.round((already + countedNow) * 1000) / 1000,
            kind,
          });
          if (kind === 'short') anyShort = true;
          if (kind === 'over') anyOver = true;
        }
      }

      const reason = input.discrepancyReason?.trim() || null;
      if (discrepancies.length > 0 && (!reason || reason.length < 5)) {
        throw new PurchaseError(
          'A quantidade contada difere da encomendada. Indique o motivo da divergência (mínimo 5 caracteres).',
          400,
        );
      }
      const approver = can(input.role, 'payments.validate');
      if (anyOver && !approver) {
        throw new PurchaseError(
          'Receber mais do que o encomendado exige um gerente ou administrador.',
          403,
        );
      }
      if (input.finalReceipt && anyShort && !approver) {
        throw new PurchaseError(
          'Fechar a encomenda com falta exige um gerente ou administrador.',
          403,
        );
      }

      let received = 0;
      for (const item of items.rows) {
        const countedNow = countedByItem.get(item.id)!;
        const already = Number(item.received_quantity ?? 0);
        const cumulative =
          Math.round((already + countedNow) * 1000) / 1000;

        if (countedNow > 0) {
          try {
            await receiveStockWithClient(client, {
              tenantId: input.tenantId,
              userId: input.userId,
              productId: item.product_id,
              batchNumber: item.batch_number ?? `OC-${number}`,
              expiryDate: item.expiry_date,
              quantity: countedNow,
              costPrice: Number(item.unit_cost),
              supplierId,
            });
          } catch (error) {
            if (error instanceof StockError) {
              throw new PurchaseError(error.message, error.status);
            }
            throw error;
          }
          received += 1;
        }

        await client.query(
          `UPDATE purchase_order_items
              SET received_quantity = $2
            WHERE id = $1`,
          [item.id, cumulative],
        );
      }

      const newStatus =
        !anyShort || input.finalReceipt ? 'received' : 'partial';

      await client.query(
        `UPDATE purchase_orders
            SET status = $2,
                received_at = CASE WHEN $2 = 'received' THEN now()
                                   ELSE received_at END
          WHERE id = $1 AND status NOT IN ('received', 'cancelled')`,
        [input.orderId, newStatus],
      );

      return {
        received,
        number,
        status: newStatus,
        discrepancies,
        beforeStatus: status,
        lines: items.rows.map((item) => ({
          itemId: item.id,
          ordered: Number(item.quantity),
          countedNow: countedByItem.get(item.id)!,
          receivedTotal:
            Math.round(
              (Number(item.received_quantity ?? 0) +
                countedByItem.get(item.id)!) *
                1000,
            ) / 1000,
        })),
      };
    },
  );

  await writeAuditOrThrow({
    tenantId: input.tenantId,
    actorUserId: input.userId,
    action: 'purchase.received',
    entity: 'purchase_order',
    entityId: input.orderId,
    before: { status: result.beforeStatus },
    after: {
      number: result.number,
      status: result.status,
      lines: result.lines,
      discrepancies: result.discrepancies,
    },
    reason: input.discrepancyReason?.trim() || null,
  });

  return {
    received: result.received,
    number: result.number,
    status: result.status,
    discrepancies: result.discrepancies,
  };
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

  await writeAuditOrThrow({
    tenantId,
    actorUserId: userId,
    action: 'purchase.cancelled',
    entity: 'purchase_order',
    entityId: orderId,
  });
}
