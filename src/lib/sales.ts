import { writeAudit } from './audit';
import { withTenant } from './db';

export class SaleError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'SaleError';
    this.status = status;
  }
}

export type PaymentInput = {
  method:
    | 'cash'
    | 'orange_money'
    | 'teletaku'
    | 'psi_cedeao'
    | 'card'
    | 'bank_transfer'
    | 'credit';
  amount: number;
  reference?: string | null;
};

export type SaleItemInput = {
  productId: string;
  quantity: number;
};

export type PrescriptionInput = {
  doctorName: string;
  doctorLicense?: string | null;
  issuedAt?: string | null;
  notes?: string | null;
};

export type CreateSaleInput = {
  tenantId: string;
  userId: string;
  items: SaleItemInput[];
  payments: PaymentInput[];
  discount?: number;
  change?: number;
  customerId?: string | null;
  localId?: string | null;
  prescription?: PrescriptionInput | null;
};

export type CreatedSale = {
  id: string;
  series: string;
  number: string;
  total: string;
  change: string;
  createdAt: string;
};

const DIGITAL_METHODS = new Set(['orange_money', 'teletaku', 'psi_cedeao']);

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

type ProductForSale = {
  id: string;
  name: string;
  unit_price: string;
  tax_rate: string;
  requires_prescription: boolean;
  is_active: boolean;
};

type BatchForSale = {
  id: string;
  product_id: string;
  quantity_available: string;
  expiry_date: string | null;
};

export async function createSale(input: CreateSaleInput): Promise<CreatedSale> {
  if (input.items.length === 0) {
    throw new SaleError('A venda não tem linhas.', 400);
  }

  const merged = new Map<string, number>();
  for (const item of input.items) {
    if (!Number.isFinite(item.quantity) || item.quantity <= 0) {
      throw new SaleError('Quantidade inválida numa linha.', 400);
    }
    merged.set(
      item.productId,
      (merged.get(item.productId) ?? 0) + item.quantity,
    );
  }

  if (input.payments.length === 0) {
    throw new SaleError('Indique pelo menos um pagamento.', 400);
  }

  const discount = round2(input.discount ?? 0);
  if (!Number.isFinite(discount) || discount < 0) {
    throw new SaleError('Desconto inválido.', 400);
  }

  const sale = await withTenant(
    { tenantId: input.tenantId, userId: input.userId },
    async (client) => {
      if (input.localId) {
        const existing = await client.query<{
          id: string;
          series: string;
          number: string;
          total: string;
          change: string;
          created_at: string;
        }>(
          `SELECT s.id, s.series, s.number::text, s.total::text,
                  s.change_amount::text AS change, s.created_at
             FROM sale_sync_keys k
             JOIN sales s ON s.id = k.sale_id AND s.tenant_id = k.tenant_id
            WHERE k.tenant_id = $1 AND k.local_id = $2
            LIMIT 1`,
          [input.tenantId, input.localId],
        );

        const found = existing.rows[0];
        if (found) {
          return {
            id: found.id,
            series: found.series,
            number: found.number,
            total: found.total,
            change: found.change,
            createdAt: found.created_at,
            duplicate: true,
          };
        }
      }

      const productIds = [...merged.keys()];

      const products = await client.query<ProductForSale>(
        `SELECT id, name, sale_price::text AS unit_price, tax_rate::text,
                requires_prescription, is_active
           FROM products
          WHERE tenant_id = $1
            AND id = ANY($2::uuid[])`,
        [input.tenantId, productIds],
      );

      const byId = new Map(products.rows.map((row) => [row.id, row]));

      for (const productId of productIds) {
        const product = byId.get(productId);
        if (!product) {
          throw new SaleError('Produto inexistente na farmácia.', 404);
        }
        if (!product.is_active) {
          throw new SaleError(`O produto "${product.name}" está inativo.`, 409);
        }
      }

      const batches = await client.query<BatchForSale>(
        `SELECT id, product_id, quantity_available::text, expiry_date::text
           FROM product_batches
          WHERE tenant_id = $1
            AND product_id = ANY($2::uuid[])
            AND quantity_available > 0
          ORDER BY expiry_date ASC NULLS LAST, received_at ASC
          FOR UPDATE`,
        [input.tenantId, productIds],
      );

      const available = new Map<string, BatchForSale[]>();
      for (const batch of batches.rows) {
        const list = available.get(batch.product_id) ?? [];
        list.push(batch);
        available.set(batch.product_id, list);
      }

      type Allocation = {
        productId: string;
        batchId: string;
        quantity: number;
        unitPrice: number;
        taxRate: number;
        description: string;
        lineTotal: number;
      };

      const allocations: Allocation[] = [];
      let subtotal = 0;

      for (const [productId, quantity] of merged) {
        const product = byId.get(productId)!;
        const price = Number(product.unit_price);
        const taxRate = Number(product.tax_rate);
        let remaining = quantity;

        for (const batch of available.get(productId) ?? []) {
          if (remaining <= 0) break;

          const onHand = Number(batch.quantity_available);
          if (onHand <= 0) continue;

          const take = Math.min(remaining, onHand);
          const lineTotal = round2(take * price);

          allocations.push({
            productId,
            batchId: batch.id,
            quantity: take,
            unitPrice: price,
            taxRate,
            description: product.name,
            lineTotal,
          });

          subtotal = round2(subtotal + lineTotal);
          remaining = round2(remaining - take);
        }

        if (remaining > 0) {
          throw new SaleError(
            `Stock insuficiente para "${product.name}" (faltam ${remaining}).`,
            409,
          );
        }
      }

      if (discount > subtotal) {
        throw new SaleError('O desconto não pode exceder o subtotal.', 400);
      }

      const total = round2(subtotal - discount);

      const received = round2(
        input.payments.reduce((sum, payment) => sum + payment.amount, 0),
      );
      const change = round2(input.change ?? 0);

      if (!Number.isFinite(change) || change < 0) {
        throw new SaleError('Troco inválido.', 400);
      }

      if (Math.abs(received - change - total) > 0.01) {
        throw new SaleError(
          `Os pagamentos somam ${received.toFixed(2)} e o troco ${change.toFixed(2)}, mas o total é ${total.toFixed(2)}.`,
          400,
        );
      }

      const cashReceived = round2(
        input.payments
          .filter((payment) => payment.method === 'cash')
          .reduce((sum, payment) => sum + payment.amount, 0),
      );

      if (change > cashReceived + 0.001) {
        throw new SaleError(
          'O troco não pode exceder o dinheiro recebido.',
          400,
        );
      }

      const appliedPayments = input.payments.map((payment) => ({
        ...payment,
        amount: round2(payment.amount),
      }));

      let toReduce = change;
      for (let index = appliedPayments.length - 1; index >= 0 && toReduce > 0; index -= 1) {
        const payment = appliedPayments[index];
        if (payment.method !== 'cash') continue;

        const reduce = Math.min(payment.amount, toReduce);
        payment.amount = round2(payment.amount - reduce);
        toReduce = round2(toReduce - reduce);
      }

      const effectivePayments = appliedPayments.filter(
        (payment) => payment.amount > 0,
      );

      for (const payment of effectivePayments) {
        if (DIGITAL_METHODS.has(payment.method)) {
          if (!payment.reference || payment.reference.trim() === '') {
            throw new SaleError(
              'Pagamentos digitais exigem uma referência de confirmação.',
              400,
            );
          }
        }
      }

      const needsPrescription = allocations.some(
        (line) => byId.get(line.productId)?.requires_prescription,
      );

      if (needsPrescription && !input.prescription?.doctorName?.trim()) {
        throw new SaleError(
          'Esta venda inclui medicamentos sujeitos a receita. Indique o médico prescritor.',
          400,
        );
      }

      if (input.customerId) {
        const customer = await client.query(
          'SELECT 1 FROM customers WHERE tenant_id = $1 AND id = $2',
          [input.tenantId, input.customerId],
        );
        if (customer.rowCount === 0) {
          throw new SaleError('Cliente inexistente.', 404);
        }
      }

      const yearRow = await client.query<{ year: number }>(
        'SELECT extract(year FROM now())::int AS year',
      );
      const year = yearRow.rows[0].year;

      const numberRow = await client.query<{ number: string }>(
        `SELECT app.next_document_number($1, 'sale', 'A', $2)::text AS number`,
        [input.tenantId, year],
      );
      const number = numberRow.rows[0].number;

      let prescriptionId: string | null = null;

      if (input.prescription?.doctorName?.trim()) {
        const prescription = await client.query<{ id: string }>(
          `INSERT INTO prescriptions
             (tenant_id, customer_id, doctor_name, doctor_license, issued_at,
              notes, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id`,
          [
            input.tenantId,
            input.customerId ?? null,
            input.prescription.doctorName.trim(),
            input.prescription.doctorLicense?.trim() || null,
            input.prescription.issuedAt || null,
            input.prescription.notes?.trim() || null,
            input.userId,
          ],
        );

        prescriptionId = prescription.rows[0].id;
      }

      const inserted = await client.query<{
        id: string;
        created_at: string;
      }>(
        `INSERT INTO sales
           (tenant_id, series, number, customer_id, cashier_id, status,
            subtotal, discount, total, change_amount, prescription_id, currency,
            local_id)
         VALUES ($1, 'A', $2, $3, $4, 'completed', $5, $6, $7, $8, $9, 'XOF',
                 $10)
         RETURNING id, created_at`,
        [
          input.tenantId,
          number,
          input.customerId ?? null,
          input.userId,
          subtotal,
          discount,
          total,
          change,
          prescriptionId,
          input.localId ?? null,
        ],
      );

      const saleId = inserted.rows[0].id;

      for (const line of allocations) {
        await client.query(
          `INSERT INTO sale_items
             (tenant_id, sale_id, product_id, batch_id, description, quantity,
              unit_price, discount, tax_rate, line_total, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 0, $8, $9, now())`,
          [
            input.tenantId,
            saleId,
            line.productId,
            line.batchId,
            line.description,
            line.quantity,
            line.unitPrice,
            line.taxRate,
            line.lineTotal,
          ],
        );

        await client.query(
          `INSERT INTO stock_movements
             (tenant_id, product_id, batch_id, type, quantity, reference_type,
              reference_id, user_id, local_id, created_at)
           VALUES ($1, $2, $3, 'sale_out', $4, 'sale', $5, $6, $7, now())`,
          [
            input.tenantId,
            line.productId,
            line.batchId,
            -line.quantity,
            saleId,
            input.userId,
            input.localId ? `${input.localId}:${line.batchId}` : null,
          ],
        );
      }

      for (const payment of effectivePayments) {
        await client.query(
          `INSERT INTO payments
             (tenant_id, sale_id, method, amount, reference, status,
              confirmed_by, confirmed_at, created_at)
           VALUES ($1, $2, $3, $4, $5, 'confirmed', $6, now(), now())`,
          [
            input.tenantId,
            saleId,
            payment.method,
            round2(payment.amount),
            payment.reference?.trim() || null,
            input.userId,
          ],
        );
      }

      if (input.localId) {
        await client.query(
          `INSERT INTO sale_sync_keys (tenant_id, local_id, sale_id)
           VALUES ($1, $2, $3)`,
          [input.tenantId, input.localId, saleId],
        );
      }

      return {
        id: saleId,
        series: 'A',
        number,
        total: total.toFixed(2),
        change: change.toFixed(2),
        createdAt: inserted.rows[0].created_at,
        duplicate: false,
      };
    },
  );

  if (!sale.duplicate) {
    await writeAudit({
      tenantId: input.tenantId,
      actorUserId: input.userId,
      action: 'sale.created',
      entity: 'sale',
      entityId: sale.id,
      after: { number: sale.number, total: sale.total },
    });
  }

  return {
    id: sale.id,
    series: sale.series,
    number: sale.number,
    total: sale.total,
    change: sale.change,
    createdAt: sale.createdAt,
  };
}

export type SaleListRow = {
  id: string;
  series: string;
  number: string;
  total: string;
  status: string;
  created_at: string;
  cashier: string | null;
  item_count: number;
};

export async function listSales(
  tenantId: string,
  userId: string,
  options: { limit?: number; offset?: number; search?: string } = {},
): Promise<{ items: SaleListRow[]; total: number }> {
  const limit = Math.min(Math.max(options.limit ?? 30, 1), 100);
  const offset = Math.max(options.offset ?? 0, 0);
  const search = options.search?.trim() ?? '';

  return withTenant({ tenantId, userId }, async (client) => {
    const { rows } = await client.query<
      SaleListRow & { total_count: string }
    >(
      `SELECT s.id,
              s.series,
              s.number::text,
              s.total::text,
              s.status,
              s.created_at,
              u.full_name AS cashier,
              (SELECT count(*) FROM sale_items i WHERE i.sale_id = s.id)::int AS item_count,
              (count(*) OVER ())::text AS total_count
         FROM sales s
         LEFT JOIN users u ON u.id = s.cashier_id
        WHERE ($1 = '' OR s.number::text LIKE $1 || '%'
               OR s.series ILIKE $1 || '%')
        ORDER BY s.created_at DESC
        LIMIT $2 OFFSET $3`,
      [search, limit, offset],
    );

    return {
      items: rows.map(({ total_count, ...row }) => row),
      total: Number(rows[0]?.total_count ?? 0),
    };
  });
}

export type SaleDetail = {
  sale: {
    id: string;
    series: string;
    number: string;
    status: string;
    subtotal: string;
    discount: string;
    total: string;
    change: string;
    created_at: string;
    cashier: string | null;
    customer: string | null;
    void_reason: string | null;
    doctor_name: string | null;
    doctor_license: string | null;
    prescription_issued_at: string | null;
  };
  items: Array<{
    id: string;
    description: string;
    quantity: string;
    unit_price: string;
    line_total: string;
    batch_number: string | null;
  }>;
  payments: Array<{
    id: string;
    method: string;
    amount: string;
    reference: string | null;
    status: string;
  }>;
};

export async function getSale(
  tenantId: string,
  userId: string,
  saleId: string,
): Promise<SaleDetail | null> {
  return withTenant({ tenantId, userId }, async (client) => {
    const sale = await client.query<SaleDetail['sale']>(
      `SELECT s.id, s.series, s.number::text, s.status, s.subtotal::text,
              s.discount::text, s.total::text, s.change_amount::text AS change,
              s.created_at,
              u.full_name AS cashier, c.name AS customer, s.void_reason,
              p.doctor_name, p.doctor_license,
              to_char(p.issued_at, 'YYYY-MM-DD') AS prescription_issued_at
         FROM sales s
         LEFT JOIN users u ON u.id = s.cashier_id
         LEFT JOIN customers c ON c.id = s.customer_id
         LEFT JOIN prescriptions p ON p.id = s.prescription_id
        WHERE s.id = $1
        LIMIT 1`,
      [saleId],
    );

    if (sale.rowCount === 0) return null;

    const items = await client.query<SaleDetail['items'][number]>(
      `SELECT i.id, i.description, i.quantity::text, i.unit_price::text,
              i.line_total::text, b.batch_number
         FROM sale_items i
         LEFT JOIN product_batches b ON b.id = i.batch_id
        WHERE i.sale_id = $1
        ORDER BY i.created_at ASC`,
      [saleId],
    );

    const payments = await client.query<SaleDetail['payments'][number]>(
      `SELECT id, method, amount::text, reference, status
         FROM payments
        WHERE sale_id = $1
        ORDER BY created_at ASC`,
      [saleId],
    );

    return {
      sale: sale.rows[0],
      items: items.rows,
      payments: payments.rows,
    };
  });
}

export async function voidSale(
  tenantId: string,
  userId: string,
  saleId: string,
  reason: string,
): Promise<void> {
  const trimmed = reason.trim();

  if (trimmed.length < 5) {
    throw new SaleError('Indique o motivo da anulação (mínimo 5 caracteres).', 400);
  }

  await withTenant({ tenantId, userId }, async (client) => {
    const { rows } = await client.query<{ status: string }>(
      'SELECT status FROM sales WHERE id = $1 FOR UPDATE',
      [saleId],
    );

    if (rows.length === 0) {
      throw new SaleError('Venda inexistente.', 404);
    }
    if (rows[0].status === 'voided') {
      throw new SaleError('A venda já está anulada.', 409);
    }

    await client.query(
      `UPDATE sales
          SET status = 'voided', void_reason = $2, voided_by = $3, voided_at = now()
        WHERE id = $1`,
      [saleId, trimmed, userId],
    );

    const items = await client.query<{
      product_id: string;
      batch_id: string | null;
      quantity: string;
    }>(
      `SELECT product_id, batch_id, quantity::text
         FROM sale_items
        WHERE sale_id = $1`,
      [saleId],
    );

    for (const item of items.rows) {
      if (!item.batch_id) continue;

      await client.query(
        `INSERT INTO stock_movements
           (tenant_id, product_id, batch_id, type, quantity, reference_type,
            reference_id, user_id, reason)
         VALUES ($1, $2, $3, 'return_in', $4, 'sale_void', $5, $6, $7)`,
        [
          tenantId,
          item.product_id,
          item.batch_id,
          Number(item.quantity),
          saleId,
          userId,
          trimmed,
        ],
      );
    }
  });

  await writeAudit({
    tenantId,
    actorUserId: userId,
    action: 'sale.voided',
    entity: 'sale',
    entityId: saleId,
    reason: trimmed,
  });
}
