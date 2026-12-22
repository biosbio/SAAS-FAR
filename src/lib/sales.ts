import { createHash } from 'node:crypto';
import { insertAudit } from './audit';
import {
  initialPaymentStatus,
  lockOpenCashSession,
  paymentReferenceAlreadyUsed,
  requiresReference,
} from './cash';
import { customerBalanceSql } from './credit';
import { withTenant } from './db';
import { can } from './rbac';
import {
  validateCredit,
  validateDiscount,
  prescriptionPresentation,
  validatePrescription,
} from './sale-rules';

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
  doctorName?: string | null;
  doctorLicense?: string | null;
  issuedAt?: string | null;
  notes?: string | null;
  /** Cliente apresentou foto da receita (sem upload; só a indicação). */
  photoPresented?: boolean | null;
};

export type CreateSaleInput = {
  tenantId: string;
  userId: string;
  /** Papel de quem vende, vindo da sessão — decide desconto e fiado. */
  role: string;
  items: SaleItemInput[];
  payments: PaymentInput[];
  discount?: number;
  discountReason?: string | null;
  change?: number;
  customerId?: string | null;
  localId?: string | null;
  /** Hora original no terminal (venda offline) — gravada, nunca decide preço. */
  terminalCreatedAt?: string | null;
  /** Criador registado na fila offline; tem de ser o utilizador da sessão. */
  creatorUserId?: string | null;
  prescription?: PrescriptionInput | null;
};

export type CreatedSale = {
  id: string;
  series: string;
  number: string;
  total: string;
  change: string;
  createdAt: string;
  /** Digital registado mas por validar por outro utilizador (FCFA). */
  pendingValidation: string;
};


const PAYMENT_METHODS = new Set([
  'cash',
  'orange_money',
  'teletaku',
  'psi_cedeao',
  'card',
  'bank_transfer',
  'credit',
]);

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/** Saldo negativo (fiado anulado já pago) nunca é crédito utilizável (38). */
export function usableCreditBalance(rawBalance: number): number {
  return Math.max(0, rawBalance);
}

/**
 * Hash canónico do payload da venda offline: a chave de idempotência fica
 * ligada a este conteúdo e ao operador (73). Repetir com outro conteúdo
 * ou outro operador é conflito, não sucesso.
 */
export function salePayloadHash(input: {
  items: SaleItemInput[];
  payments: PaymentInput[];
  discount?: number;
  discountReason?: string | null;
  change?: number;
  customerId?: string | null;
  prescription?: PrescriptionInput | null;
}): string {
  const merged = new Map<string, number>();
  for (const item of input.items) {
    merged.set(item.productId, (merged.get(item.productId) ?? 0) + item.quantity);
  }
  const canonical = {
    items: [...merged.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([productId, quantity]) => ({ productId, quantity })),
    payments: input.payments
      .map((payment) => ({
        method: payment.method,
        amount: round2(payment.amount),
        reference: payment.reference?.trim() || null,
      }))
      .sort((a, b) =>
        `${a.method}:${a.amount}:${a.reference ?? ''}`.localeCompare(
          `${b.method}:${b.amount}:${b.reference ?? ''}`,
        ),
      ),
    discount: round2(input.discount ?? 0),
    discountReason: input.discountReason?.trim() || null,
    change: round2(input.change ?? 0),
    customerId: input.customerId ?? null,
    prescription: input.prescription
      ? {
          doctorName: input.prescription.doctorName?.trim() || null,
          doctorLicense: input.prescription.doctorLicense?.trim() || null,
          issuedAt: input.prescription.issuedAt || null,
          notes: input.prescription.notes?.trim() || null,
          photoPresented: input.prescription.photoPresented ?? false,
        }
      : null,
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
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

  for (const payment of input.payments) {
    if (!PAYMENT_METHODS.has(payment.method)) {
      throw new SaleError('Método de pagamento inválido.', 400);
    }
    if (!Number.isFinite(payment.amount) || payment.amount <= 0) {
      throw new SaleError('Valor de pagamento inválido.', 400);
    }
  }

  if (input.creatorUserId && input.creatorUserId !== input.userId) {
    throw new SaleError(
      'Esta venda offline foi criada por outro operador e só ele a pode sincronizar.',
      403,
    );
  }
  let terminalCreatedAt: Date | null = null;
  if (input.terminalCreatedAt) {
    terminalCreatedAt = new Date(input.terminalCreatedAt);
    const ageMs = Date.now() - terminalCreatedAt.getTime();
    if (
      Number.isNaN(terminalCreatedAt.getTime()) ||
      ageMs < -24 * 60 * 60 * 1000 ||
      ageMs > 30 * 24 * 60 * 60 * 1000
    ) {
      throw new SaleError(
        'Hora original da venda offline inválida ou demasiado antiga. Fale com o gerente.',
        400,
      );
    }
  }

  const discount = round2(input.discount ?? 0);
  if (!Number.isFinite(discount) || discount < 0) {
    throw new SaleError('Desconto inválido.', 400);
  }

  const sale = await withTenant(
    { tenantId: input.tenantId, userId: input.userId },
    async (client) => {
      const payloadHash = input.localId ? salePayloadHash(input) : null;

      if (input.localId) {
        // Serializa sincronizações concorrentes da mesma venda offline:
        // quem perde a corrida espera e depois devolve a venda existente
        // em vez de falhar (75).
        await client.query(
          'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
          [`sale-sync:${input.tenantId}:${input.localId}`],
        );

        const existing = await client.query<{
          id: string;
          series: string;
          number: string;
          total: string;
          change: string;
          created_at: string;
          status: string;
          cashier_id: string | null;
          key_cashier_id: string | null;
          payload_hash: string | null;
        }>(
          `SELECT s.id, s.series, s.number::text, s.total::text,
                  s.change_amount::text AS change, s.created_at, s.status,
                  s.cashier_id, k.cashier_id AS key_cashier_id,
                  k.payload_hash
             FROM sale_sync_keys k
             JOIN sales s ON s.id = k.sale_id AND s.tenant_id = k.tenant_id
            WHERE k.tenant_id = $1 AND k.local_id = $2
            LIMIT 1`,
          [input.tenantId, input.localId],
        );

        const found = existing.rows[0];
        if (found) {
          const boundCashier = found.key_cashier_id ?? found.cashier_id;
          if (boundCashier && boundCashier !== input.userId) {
            throw new SaleError(
              'Esta venda offline já foi registada por outro operador.',
              409,
            );
          }
          if (found.payload_hash && found.payload_hash !== payloadHash) {
            throw new SaleError(
              'A chave desta venda offline já foi usada com outros dados. Não foi registada uma nova venda.',
              409,
            );
          }
          if (found.status !== 'completed') {
            // Repetir uma venda anulada não é sucesso (74): a fila offline
            // tem de sinalizar, não limpar como registada.
            throw new SaleError(
              `Esta venda já foi registada e está ${found.status === 'voided' ? 'anulada' : 'noutro estado'}. Não foi registada uma nova venda.`,
              409,
            );
          }
          const pending = await client.query<{ total: string }>(
            `SELECT coalesce(sum(amount), 0)::text AS total
               FROM payments WHERE sale_id = $1 AND status = 'pending'`,
            [found.id],
          );
          return {
            id: found.id,
            series: found.series,
            number: found.number,
            total: found.total,
            change: found.change,
            createdAt: found.created_at,
            pendingValidation: Number(pending.rows[0]?.total ?? 0).toFixed(2),
            duplicate: true,
            cashSessionId: null as string | null,
          };
        }
      }

      // Sem caixa aberta não há venda (36): online ou sincronização
      // offline, a venda liga-se à sessão aberta no momento do registo e
      // entra na conferência desse turno. O bloqueio serializa com o
      // fecho (67). A repetição idempotente acima não precisa de caixa.
      const cashSession = await lockOpenCashSession(client);
      if (!cashSession) {
        throw new SaleError(
          'Não há caixa aberta. Abra a caixa antes de vender ou sincronizar vendas.',
          409,
        );
      }

      const productIds = [...merged.keys()];

      // FOR SHARE ordenado (90): preço/receita/ativo não mudam a meio da
      // venda; quem altera o produto espera pelo commit desta venda.
      const products = await client.query<ProductForSale>(
        `SELECT id, name, sale_price::text AS unit_price, tax_rate::text,
                requires_prescription, is_active
           FROM products
          WHERE tenant_id = $1
            AND id = ANY($2::uuid[])
          ORDER BY id
          FOR SHARE`,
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
            AND (expiry_date IS NULL OR expiry_date >= current_date)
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

      const discountError = validateDiscount({
        role: input.role,
        subtotal,
        discount,
        reason: input.discountReason,
      });
      if (discountError) {
        throw new SaleError(
          discountError,
          discountError.includes('não pode dar desconto') ? 403 : 400,
        );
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

      // Todo o pagamento que não é dinheiro nem fiado exige referência
      // (digital, cartão e transferência) e ela só pode ser usada uma
      // vez no tenant (35). Referências repetidas na mesma venda também
      // são recusadas.
      const seenReferences = new Set<string>();
      for (const payment of effectivePayments) {
        if (!requiresReference(payment.method)) continue;
        const reference = payment.reference?.trim() ?? '';
        if (reference === '') {
          throw new SaleError(
            'Pagamentos sem dinheiro vivo exigem uma referência de confirmação.',
            400,
          );
        }
        const key = `${payment.method}:${reference.toLowerCase()}`;
        if (seenReferences.has(key)) {
          throw new SaleError(
            'A mesma referência foi usada duas vezes nesta venda.',
            409,
          );
        }
        seenReferences.add(key);
      }
      // Ordem fixa dos advisory locks de referência: sem deadlock entre
      // vendas concorrentes com várias referências.
      const referencePayments = effectivePayments
        .filter((payment) => requiresReference(payment.method))
        .sort((a, b) =>
          `${a.method}:${a.reference!.trim().toLowerCase()}`.localeCompare(
            `${b.method}:${b.reference!.trim().toLowerCase()}`,
          ),
        );
      for (const payment of referencePayments) {
        const used = await paymentReferenceAlreadyUsed(
          client,
          input.tenantId,
          payment.method,
          payment.reference!.trim(),
        );
        if (used) {
          throw new SaleError(
            'Esta referência de pagamento já foi usada. Confirme a referência no comprovativo.',
            409,
          );
        }
      }

      const needsPrescription = allocations.some(
        (line) => byId.get(line.productId)?.requires_prescription,
      );

      // Receita opcional: nunca bloqueia a venda; só valida o que foi
      // preenchido e regista como foi apresentada (auditoria do dono).
      const todayRow = await client.query<{ today: string }>(
        'SELECT current_date::text AS today',
      );
      const prescriptionError = validatePrescription(
        input.prescription,
        todayRow.rows[0].today,
      );
      if (prescriptionError) {
        throw new SaleError(prescriptionError, 400);
      }
      const presentation = prescriptionPresentation({
        needsPrescription,
        prescription: input.prescription,
      });

      const creditAmount = round2(
        effectivePayments
          .filter((payment) => payment.method === 'credit')
          .reduce((sum, payment) => sum + payment.amount, 0),
      );

      if (input.customerId || creditAmount > 0) {
        // FOR UPDATE serializa vendas a fiado do mesmo cliente: duas vendas
        // simultâneas não passam as duas por cima do limite.
        const customer = input.customerId
          ? await client.query<{ credit_limit: string }>(
              `SELECT credit_limit::text FROM customers
                WHERE tenant_id = $1 AND id = $2 AND anonymized_at IS NULL
                FOR UPDATE`,
              [input.tenantId, input.customerId],
            )
          : null;

        if (input.customerId && (!customer || customer.rowCount === 0)) {
          throw new SaleError('Cliente inexistente.', 404);
        }

        if (creditAmount > 0) {
          let currentBalance = 0;
          if (input.customerId) {
            const balance = await client.query<{ balance: string }>(
              `SELECT ${customerBalanceSql()}::text AS balance`,
              [input.tenantId, input.customerId],
            );
            currentBalance = usableCreditBalance(
              Number(balance.rows[0]?.balance ?? 0),
            );
          }

          const creditError = validateCredit({
            role: input.role,
            customerId: input.customerId,
            creditAmount,
            currentBalance,
            creditLimit: Number(customer?.rows[0]?.credit_limit ?? 0),
          });
          if (creditError) {
            throw new SaleError(
              creditError,
              creditError.includes('não pode autorizar fiado') ? 403 : 400,
            );
          }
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

      if (
        input.prescription?.doctorName?.trim() ||
        input.prescription?.doctorLicense?.trim() ||
        input.prescription?.issuedAt ||
        input.prescription?.notes?.trim()
      ) {
        const prescription = await client.query<{ id: string }>(
          `INSERT INTO prescriptions
             (tenant_id, customer_id, doctor_name, doctor_license, issued_at,
              notes, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id`,
          [
            input.tenantId,
            input.customerId ?? null,
            input.prescription.doctorName?.trim() || null,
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
            subtotal, discount, discount_reason, total, change_amount,
            prescription_id, prescription_presentation, currency, local_id, cash_session_id,
            terminal_created_at, synced_at)
         VALUES ($1, 'A', $2, $3, $4, 'completed', $5, $6, $7, $8, $9, $10,
                 $11, 'XOF', $12, $13, $14, $15)
         RETURNING id, created_at`,
        [
          input.tenantId,
          number,
          input.customerId ?? null,
          input.userId,
          subtotal,
          discount,
          discount > 0 ? input.discountReason?.trim() : null,
          total,
          change,
          prescriptionId,
          presentation,
          input.localId ?? null,
          cashSession.id,
          terminalCreatedAt,
          input.localId ? new Date() : null,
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

      // Digital fica «por validar»: quem vende não confirma o próprio
      // recebimento; outro utilizador com payments.validate confirma a
      // referência depois, sem bloquear a venda. Dinheiro/fiado
      // confirmam no registo.
      let pendingValidation = 0;
      for (const payment of effectivePayments) {
        const status = initialPaymentStatus(payment.method);
        if (status === 'pending') {
          pendingValidation = round2(pendingValidation + payment.amount);
        }
        await client.query(
          `INSERT INTO payments
             (tenant_id, sale_id, method, amount, reference, status,
              confirmed_by, confirmed_at, created_at)
           VALUES ($1, $2, $3, $4, $5, $6::app.payment_status,
                   CASE WHEN $6::text = 'confirmed' THEN $7::uuid END,
                   CASE WHEN $6::text = 'confirmed' THEN now() END,
                   now())`,
          [
            input.tenantId,
            saleId,
            payment.method,
            round2(payment.amount),
            payment.reference?.trim() || null,
            status,
            input.userId,
          ],
        );
      }

      if (input.localId) {
        await client.query(
          `INSERT INTO sale_sync_keys
             (tenant_id, local_id, sale_id, cashier_id, payload_hash)
           VALUES ($1, $2, $3, $4, $5)`,
          [input.tenantId, input.localId, saleId, input.userId, payloadHash],
        );
      }

      await insertAudit(client, {
        tenantId: input.tenantId,
        actorUserId: input.userId,
        actorRole: input.role,
        action: 'sale.created',
        entity: 'sale',
        entityId: saleId,
        after: {
          number,
          total: total.toFixed(2),
          discount,
          discountReason: input.discountReason?.trim() || null,
          cashSessionId: cashSession.id,
          pendingValidation: pendingValidation.toFixed(2),
          prescriptionPresentation: presentation,
          payments: effectivePayments.map((payment) => ({
            method: payment.method,
            amount: round2(payment.amount),
            reference: payment.reference?.trim() || null,
            status: initialPaymentStatus(payment.method),
          })),
        },
      });

      return {
        id: saleId,
        series: 'A',
        number,
        total: total.toFixed(2),
        change: change.toFixed(2),
        createdAt: inserted.rows[0].created_at,
        pendingValidation: pendingValidation.toFixed(2),
        duplicate: false,
        cashSessionId: cashSession.id as string | null,
      };
    },
  );

  return {
    id: sale.id,
    series: sale.series,
    number: sale.number,
    total: sale.total,
    change: sale.change,
    createdAt: sale.createdAt,
    pendingValidation: sale.pendingValidation,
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
  options: {
    limit?: number;
    offset?: number;
    search?: string;
    /** Sem reports.view, só as próprias vendas (contagem cega, 24). */
    role?: string;
  } = {},
): Promise<{ items: SaleListRow[]; total: number }> {
  const limit = Math.min(Math.max(options.limit ?? 30, 1), 100);
  const offset = Math.max(options.offset ?? 0, 0);
  const search = options.search?.trim() ?? '';
  const ownOnly = !options.role || !can(options.role, 'reports.view');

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
          AND ($4::boolean IS FALSE OR s.cashier_id = $5)
        ORDER BY s.created_at DESC
        LIMIT $2 OFFSET $3`,
      [search, limit, offset, ownOnly, userId],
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
    cashier_id: string | null;
    customer: string | null;
    customer_id: string | null;
    void_reason: string | null;
    refund_method: string | null;
    refund_reference: string | null;
    refund_amount: string | null;
    doctor_name: string | null;
    doctor_license: string | null;
    prescription_issued_at: string | null;
    prescription_presentation: string;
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
    confirmed_by_name: string | null;
    rejected_by_name: string | null;
    rejection_reason: string | null;
    notes: string | null;
  }>;
};

export async function getSale(
  tenantId: string,
  userId: string,
  saleId: string,
  role?: string,
): Promise<SaleDetail | null> {
  // Sem reports.view, só a própria venda: o detalhe de outro operador
  // revelaria métodos/valores do turno aberto (24).
  const ownOnly = !role || !can(role, 'reports.view');
  return withTenant({ tenantId, userId }, async (client) => {
    const sale = await client.query<SaleDetail['sale']>(
      `SELECT s.id, s.series, s.number::text, s.status, s.subtotal::text,
              s.discount::text, s.total::text, s.change_amount::text AS change,
              s.created_at,
              u.full_name AS cashier, s.cashier_id, c.name AS customer,
              s.customer_id,
              s.void_reason, s.refund_method::text AS refund_method,
              s.refund_reference, s.refund_amount::text AS refund_amount,
              p.doctor_name, p.doctor_license,
              to_char(p.issued_at, 'YYYY-MM-DD') AS prescription_issued_at,
              s.prescription_presentation
         FROM sales s
         LEFT JOIN users u ON u.id = s.cashier_id
         LEFT JOIN customers c ON c.id = s.customer_id
         LEFT JOIN prescriptions p ON p.id = s.prescription_id
        WHERE s.id = $1
          AND ($2::boolean IS FALSE OR s.cashier_id = $3)
        LIMIT 1`,
      [saleId, ownOnly, userId],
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
      `SELECT p.id, p.method, p.amount::text, p.reference, p.status::text,
              u.full_name AS confirmed_by_name,
              ur.full_name AS rejected_by_name, p.rejection_reason,
              p.notes
         FROM payments p
         LEFT JOIN users u ON u.id = p.confirmed_by
         LEFT JOIN users ur ON ur.id = p.rejected_by
        WHERE p.sale_id = $1
        ORDER BY p.created_at ASC, p.method ASC`,
      [saleId],
    );

    return {
      sale: sale.rows[0],
      items: items.rows,
      payments: payments.rows,
    };
  });
}

export type VoidRefundInput = {
  method:
    | 'cash'
    | 'orange_money'
    | 'teletaku'
    | 'psi_cedeao'
    | 'card'
    | 'bank_transfer';
  reference?: string | null;
};

/**
 * Reembolso devido ao anular: tudo o que foi pago sem ser fiado, mais a
 * parte do fiado já paga pelo cliente que ficaria como saldo negativo.
 * Exportado para teste.
 */
export function voidRefundDue(input: {
  nonCreditPaid: number;
  balanceAfterVoidWithoutRefund: number;
}): { refundTotal: number; creditExcess: number } {
  const creditExcess = round2(
    Math.max(0, -input.balanceAfterVoidWithoutRefund),
  );
  return {
    creditExcess,
    refundTotal: round2(input.nonCreditPaid + creditExcess),
  };
}

/**
 * Anulação com separação de funções e reembolso registado (37/38/39):
 * - quem vendeu não anula a própria venda;
 * - o reembolso (método/referência/valor calculado no servidor) fica na
 *   venda e sai da sessão de caixa aberta no momento da anulação — nunca
 *   é uma saída invisível de uma sessão já fechada;
 * - fiado já pago pelo cliente é reembolsado com lançamento
 *   compensatório ligado à caixa aberta: o saldo volta a >= 0 e nunca
 *   fica negativo reutilizável acima do limite;
 * - digital por validar não é reembolsado (pode nunca ter entrado) e
 *   fica cancelado pela anulação.
 */
export async function voidSale(
  tenantId: string,
  userId: string,
  saleId: string,
  reason: string,
  refund?: VoidRefundInput | null,
): Promise<{
  refundAmount: string;
  refundMethod: string | null;
  creditExcess: string;
  pendingValidationCancelled: string;
}> {
  const trimmed = reason.trim();

  if (trimmed.length < 5) {
    throw new SaleError('Indique o motivo da anulação (mínimo 5 caracteres).', 400);
  }

  const result = await withTenant({ tenantId, userId }, async (client) => {
    // Mesma ordem de bloqueios da venda/pagamento: caixa primeiro.
    const cashSession = await lockOpenCashSession(client);

    const { rows } = await client.query<{
      status: string;
      cashier_id: string | null;
      customer_id: string | null;
      cash_session_id: string | null;
      total: string;
    }>(
      `SELECT status, cashier_id, customer_id, cash_session_id,
              total::text
         FROM sales WHERE id = $1 FOR UPDATE`,
      [saleId],
    );

    if (rows.length === 0) {
      throw new SaleError('Venda inexistente.', 404);
    }
    const sale = rows[0];
    if (sale.status === 'voided') {
      throw new SaleError('A venda já está anulada.', 409);
    }
    if (sale.status !== 'completed') {
      throw new SaleError('Só vendas concluídas podem ser anuladas.', 409);
    }
    if (sale.cashier_id && sale.cashier_id === userId) {
      throw new SaleError(
        'Quem fez a venda não pode anulá-la. Peça a outro gerente ou administrador.',
        403,
      );
    }

    const payments = await client.query<{
      method: string;
      amount: string;
      status: string;
    }>(
      `SELECT method::text, amount::text, status::text
         FROM payments WHERE sale_id = $1`,
      [saleId],
    );
    // Reembolso só do que foi CONFIRMADO recebido: digital por validar
    // pode nunca ter entrado — reembolsá-lo em dinheiro seria saída sem
    // entrada. Por validar fica cancelado pela anulação (não valida
    // depois); se o dinheiro entrou mesmo, validar antes de anular.
    const nonCreditPaid = round2(
      payments.rows
        .filter(
          (payment) =>
            payment.method !== 'credit' && payment.status === 'confirmed',
        )
        .reduce((sum, payment) => sum + Number(payment.amount), 0),
    );
    const pendingCancelled = round2(
      payments.rows
        .filter((payment) => payment.status === 'pending')
        .reduce((sum, payment) => sum + Number(payment.amount), 0),
    );
    const creditAmount = round2(
      payments.rows
        .filter((payment) => payment.method === 'credit')
        .reduce((sum, payment) => sum + Number(payment.amount), 0),
    );

    let balanceAfterVoid = 0;
    if (sale.customer_id && creditAmount > 0) {
      // Bloqueia o cliente na mesma ordem do pagamento de dívida: a
      // anulação e um pagamento simultâneo não se cruzam (38).
      await client.query(
        'SELECT 1 FROM customers WHERE id = $1 FOR UPDATE',
        [sale.customer_id],
      );
      const balance = await client.query<{ balance: string }>(
        `SELECT ${customerBalanceSql('$3')}::text AS balance`,
        [tenantId, sale.customer_id, saleId],
      );
      balanceAfterVoid = Number(balance.rows[0]?.balance ?? 0);
    }

    const { refundTotal, creditExcess } = voidRefundDue({
      nonCreditPaid,
      balanceAfterVoidWithoutRefund: balanceAfterVoid,
    });

    let refundMethod: string | null = null;
    let refundReference: string | null = null;

    if (refundTotal > 0) {
      if (!cashSession) {
        throw new SaleError(
          'Abra a caixa antes de anular: o reembolso tem de sair de uma sessão aberta e ficar na conferência.',
          409,
        );
      }
      if (!refund?.method) {
        throw new SaleError(
          'Indique como o reembolso foi feito ao cliente (método de reembolso).',
          400,
        );
      }
      refundMethod = refund.method;
      refundReference = refund.reference?.trim() || null;
      if (requiresReference(refundMethod) && !refundReference) {
        throw new SaleError(
          'Reembolso sem dinheiro vivo exige uma referência de confirmação.',
          400,
        );
      }
      if (refundReference) {
        const used = await paymentReferenceAlreadyUsed(
          client,
          tenantId,
          refundMethod,
          refundReference,
        );
        if (used) {
          throw new SaleError(
            'Esta referência de reembolso já foi usada. Confirme a referência no comprovativo.',
            409,
          );
        }
      }
    }

    await client.query(
      `UPDATE sales
          SET status = 'voided', void_reason = $2, voided_by = $3,
              voided_at = now(), refund_method = $4::app.payment_method,
              refund_reference = $5, refund_amount = $6
        WHERE id = $1`,
      [
        saleId,
        trimmed,
        userId,
        refundMethod,
        refundReference,
        refundTotal > 0 ? refundTotal.toFixed(2) : null,
      ],
    );

    // Lançamento compensatório: o excesso de fiado já pago foi
    // reembolsado acima; sem este lançamento o saldo ficava negativo e
    // reutilizável em vendas a fiado sucessivas acima do limite.
    let adjustmentId: string | null = null;
    if (creditExcess > 0 && sale.customer_id) {
      const adjustment = await client.query<{ id: string }>(
        `INSERT INTO customer_balance_adjustments
           (tenant_id, customer_id, sale_id, kind, amount, cash_session_id,
            refund_method, refund_reference, reason, created_by)
         VALUES ($1, $2, $3, 'void_credit_excess_refund', $4, $5,
                 $6::app.payment_method, $7, $8, $9)
         RETURNING id`,
        [
          tenantId,
          sale.customer_id,
          saleId,
          creditExcess.toFixed(2),
          cashSession?.id ?? null,
          refundMethod,
          refundReference,
          trimmed,
          userId,
        ],
      );
      adjustmentId = adjustment.rows[0].id;
    }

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

    await insertAudit(client, {
      tenantId,
      actorUserId: userId,
      action: 'sale.voided',
      entity: 'sale',
      entityId: saleId,
      before: { status: 'completed', total: sale.total },
      after: {
        status: 'voided',
        cashierId: sale.cashier_id,
        refundAmount: refundTotal.toFixed(2),
        refundMethod,
        refundReference,
        creditExcessRefunded: creditExcess.toFixed(2),
        balanceAdjustmentId: adjustmentId,
        pendingValidationCancelled: pendingCancelled.toFixed(2),
        originalCashSessionId: sale.cash_session_id,
        refundCashSessionId: refundTotal > 0 ? cashSession?.id ?? null : null,
      },
      reason: trimmed,
    });

    return {
      refundAmount: refundTotal.toFixed(2),
      refundMethod,
      creditExcess: creditExcess.toFixed(2),
      pendingValidationCancelled: pendingCancelled.toFixed(2),
    };
  });

  return result;
}
