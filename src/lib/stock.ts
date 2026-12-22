import type { PoolClient } from 'pg';
import { writeAuditOrThrow } from './audit';
import { withTenant } from './db';

export class StockError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'StockError';
    this.status = status;
  }
}

export type ReceiveStockInput = {
  tenantId: string;
  userId: string;
  productId: string;
  batchNumber: string;
  expiryDate?: string | null;
  quantity: number;
  costPrice: number;
  supplierId?: string | null;
};

export type ReceivedBatch = {
  batchId: string;
  productName: string;
  batchNumber: string;
  quantityAvailable: string;
};

export async function receiveStock(
  input: ReceiveStockInput,
): Promise<ReceivedBatch> {
  const result = await withTenant(
    { tenantId: input.tenantId, userId: input.userId },
    (client) => receiveStockWithClient(client, input),
  );

  await writeAuditOrThrow({
    tenantId: input.tenantId,
    actorUserId: input.userId,
    action: 'stock.received',
    entity: 'product_batch',
    entityId: result.batchId,
    after: {
      product: result.productName,
      batch: result.batchNumber,
      quantity: input.quantity,
      cost: input.costPrice,
    },
  });

  return result;
}

/**
 * Entrada de stock dentro de uma transação já aberta (ex.: receção de
 * encomenda). Quem chama é responsável pelo COMMIT/ROLLBACK e pela auditoria.
 */
export async function receiveStockWithClient(
  client: PoolClient,
  input: ReceiveStockInput,
): Promise<ReceivedBatch> {
  const batchNumber = input.batchNumber.trim();

  if (batchNumber === '') {
    throw new StockError('Indique o número do lote.', 400);
  }
  if (!Number.isFinite(input.quantity) || input.quantity <= 0) {
    throw new StockError('A quantidade deve ser maior do que zero.', 400);
  }
  if (!Number.isFinite(input.costPrice) || input.costPrice < 0) {
    throw new StockError('O custo unitário é inválido.', 400);
  }
  if (input.expiryDate && !/^\d{4}-\d{2}-\d{2}$/.test(input.expiryDate)) {
    throw new StockError('Data de validade inválida.', 400);
  }
  if (input.expiryDate) {
    const parsed = new Date(`${input.expiryDate}T00:00:00Z`);
    if (
      Number.isNaN(parsed.getTime()) ||
      parsed.toISOString().slice(0, 10) !== input.expiryDate
    ) {
      throw new StockError('Data de validade inválida.', 400);
    }
    if (input.expiryDate < new Date().toISOString().slice(0, 10)) {
      throw new StockError(
        'Não é possível dar entrada de um lote já expirado.',
        400,
      );
    }
  }

  {
      const product = await client.query<{ name: string; is_active: boolean }>(
        'SELECT name, is_active FROM products WHERE id = $1',
        [input.productId],
      );

      if (product.rowCount === 0) {
        throw new StockError('Produto inexistente.', 404);
      }
      if (!product.rows[0].is_active) {
        throw new StockError('O produto está inativo.', 409);
      }

      if (input.supplierId) {
        const supplier = await client.query(
          'SELECT 1 FROM suppliers WHERE id = $1',
          [input.supplierId],
        );
        if (supplier.rowCount === 0) {
          throw new StockError('Fornecedor inexistente.', 404);
        }
      }

      const expiry = input.expiryDate ?? null;

      const batch = await client.query<{
        id: string;
        quantity_available: string;
      }>(
        `INSERT INTO product_batches
           (tenant_id, product_id, batch_number, expiry_date,
            quantity_received, quantity_available, cost_price, supplier_id)
         VALUES ($1, $2, $3, $4, $5, 0, $6, $7)
         ON CONFLICT (tenant_id, product_id, batch_number, expiry_date)
         DO UPDATE SET quantity_received = product_batches.quantity_received
                                       + EXCLUDED.quantity_received
         RETURNING id, quantity_available::text`,
        [
          input.tenantId,
          input.productId,
          batchNumber,
          expiry,
          input.quantity,
          input.costPrice,
          input.supplierId ?? null,
        ],
      );

      const batchId = batch.rows[0].id;

      await client.query(
        `INSERT INTO stock_movements
           (tenant_id, product_id, batch_id, type, quantity, unit_cost,
            reference_type, user_id)
         VALUES ($1, $2, $3, 'purchase_in', $4, $5, 'manual_receipt', $6)`,
        [
          input.tenantId,
          input.productId,
          batchId,
          input.quantity,
          input.costPrice,
          input.userId,
        ],
      );

      const available = await client.query<{ quantity_available: string }>(
        'SELECT quantity_available::text FROM product_batches WHERE id = $1',
        [batchId],
      );

      return {
        batchId,
        productName: product.rows[0].name,
        batchNumber,
        quantityAvailable: available.rows[0].quantity_available,
      };
  }
}

export type ExpiringBatch = {
  id: string;
  product_name: string;
  batch_number: string;
  expiry_date: string;
  days_left: number;
  quantity_available: string;
};

export async function listExpiringBatches(
  tenantId: string,
  userId: string,
  days = 90,
  limit = 50,
): Promise<ExpiringBatch[]> {
  const window = Math.min(Math.max(days, 1), 730);

  return withTenant({ tenantId, userId }, async (client) => {
    const { rows } = await client.query<ExpiringBatch>(
      `SELECT b.id, p.name AS product_name, b.batch_number,
              to_char(b.expiry_date, 'YYYY-MM-DD') AS expiry_date,
              (b.expiry_date - current_date)::int AS days_left,
              b.quantity_available::text
         FROM product_batches b
         JOIN products p ON p.id = b.product_id
        WHERE b.quantity_available > 0
          AND b.expiry_date IS NOT NULL
          AND b.expiry_date <= current_date + ($1::int)
        ORDER BY b.expiry_date ASC
        LIMIT $2`,
      [window, Math.min(Math.max(limit, 1), 200)],
    );
    return rows;
  });
}

export type MovementRow = {
  id: string;
  product_name: string;
  batch_number: string | null;
  type: string;
  quantity: string;
  created_at: string;
};

export async function listMovements(
  tenantId: string,
  userId: string,
  limit = 50,
): Promise<MovementRow[]> {
  return withTenant({ tenantId, userId }, async (client) => {
    const { rows } = await client.query<MovementRow>(
      `SELECT m.id,
              p.name AS product_name,
              b.batch_number,
              m.type::text,
              m.quantity::text,
              m.created_at
         FROM stock_movements m
         JOIN products p ON p.id = m.product_id
         LEFT JOIN product_batches b ON b.id = m.batch_id
        ORDER BY m.created_at DESC
        LIMIT $1`,
      [Math.min(Math.max(limit, 1), 200)],
    );
    return rows;
  });
}
