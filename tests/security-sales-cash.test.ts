import { beforeAll, describe, expect, it, vi } from 'vitest';
import { can } from '../src/lib/rbac';

// Os módulos de venda/caixa importam a configuração da BD; valores locais
// fictícios chegam para carregar as funções puras (sem ligar a nada).
vi.stubEnv('DATABASE_URL', 'postgres://svc:svc@localhost:5432/saasfar');
vi.stubEnv('DATABASE_URL_APP', 'postgres://app:app@localhost:5432/saasfar');
vi.stubEnv('APP_SECRET', 'segredo-de-teste-com-mais-de-32-caracteres');
vi.stubEnv(
  'TOTP_ENCRYPTION_KEY',
  Buffer.alloc(32, 7).toString('base64'),
);

type SalesModule = typeof import('../src/lib/sales');
type CashModule = typeof import('../src/lib/cash');
type ProductsModule = typeof import('../src/lib/products');
type PurchasesModule = typeof import('../src/lib/purchases');

let sales: SalesModule;
let cash: CashModule;
let products: ProductsModule;
let purchases: PurchasesModule;

beforeAll(async () => {
  sales = await import('../src/lib/sales');
  cash = await import('../src/lib/cash');
  products = await import('../src/lib/products');
  purchases = await import('../src/lib/purchases');
});

describe('permissões (14/24/34/60/61)', () => {
  it('técnico não valida pagamentos, não gere stock nem vê relatórios', () => {
    expect(can('technician', 'payments.validate')).toBe(false);
    expect(can('technician', 'stock.manage')).toBe(false);
    expect(can('technician', 'reports.view')).toBe(false);
    expect(can('technician', 'sales.create')).toBe(true);
    expect(can('technician', 'cash.close')).toBe(true);
  });

  it('preço/receita só administrador', () => {
    expect(can('pharmacy_admin', 'products.price')).toBe(true);
    expect(can('manager', 'products.price')).toBe(false);
    expect(can('pharmacist', 'products.price')).toBe(false);
    expect(can('technician', 'products.price')).toBe(false);
  });

  it('gerente valida pagamentos de dívida', () => {
    expect(can('manager', 'payments.validate')).toBe(true);
    expect(can('pharmacist', 'payments.validate')).toBe(false);
  });
});

describe('referência obrigatória (28/35)', () => {
  it('tudo o que não é dinheiro nem fiado exige referência', () => {
    for (const method of [
      'orange_money',
      'teletaku',
      'psi_cedeao',
      'card',
      'bank_transfer',
    ]) {
      expect(cash.requiresReference(method)).toBe(true);
    }
    expect(cash.requiresReference('cash')).toBe(false);
    expect(cash.requiresReference('credit')).toBe(false);
  });
});

describe('fecho de caixa (53/68)', () => {
  it('diferenças que se compensam entre métodos exigem justificação', () => {
    const result = cash.cashDifferences(
      { cash: '1000.00', orange_money: '500.00' },
      { cash: 500, orange_money: 1000 },
    );
    expect(result.totalDifference).toBe(0);
    expect(result.needsJustification).toBe(true);
  });

  it('contagem certa não exige justificação; método omitido conta zero', () => {
    const result = cash.cashDifferences({ cash: '1000.00' }, { cash: 1000 });
    expect(result.needsJustification).toBe(false);
    expect(result.counted.orange_money).toBe('0.00');
  });

  it('limite de tentativas falhadas está definido', () => {
    expect(cash.MAX_CLOSE_FAILURES).toBeGreaterThan(0);
    expect(cash.MAX_CLOSE_FAILURES).toBeLessThanOrEqual(5);
  });
});

describe('idempotência offline ligada ao payload (73)', () => {
  const base = {
    items: [{ productId: 'p1', quantity: 2 }],
    payments: [{ method: 'cash' as const, amount: 700 }],
    customerId: null,
  };

  it('mesmo payload, mesmo hash (ordem das linhas não importa)', () => {
    const a = sales.salePayloadHash({
      items: [
        { productId: 'p2', quantity: 1 },
        { productId: 'p1', quantity: 2 },
      ],
      payments: [{ method: 'cash', amount: 700 }],
    });
    const b = sales.salePayloadHash({
      items: [
        { productId: 'p1', quantity: 1 },
        { productId: 'p1', quantity: 1 },
        { productId: 'p2', quantity: 1 },
      ],
      payments: [{ method: 'cash', amount: 700 }],
    });
    expect(a).toBe(b);
  });

  it('payload diferente, hash diferente', () => {
    expect(sales.salePayloadHash(base)).not.toBe(
      sales.salePayloadHash({
        ...base,
        payments: [{ method: 'cash', amount: 701 }],
      }),
    );
    expect(sales.salePayloadHash(base)).not.toBe(
      sales.salePayloadHash({ ...base, customerId: 'cliente-1' }),
    );
  });
});

describe('anulação e fiado (38/39)', () => {
  it('saldo negativo nunca é crédito utilizável', () => {
    expect(sales.usableCreditBalance(-5000)).toBe(0);
    expect(sales.usableCreditBalance(0)).toBe(0);
    expect(sales.usableCreditBalance(250)).toBe(250);
  });

  it('reembolso cobre pagamento direto e fiado já pago', () => {
    // Venda a dinheiro anulada: reembolsa o pago.
    expect(
      sales.voidRefundDue({
        nonCreditPaid: 700,
        balanceAfterVoidWithoutRefund: 0,
      }),
    ).toEqual({ refundTotal: 700, creditExcess: 0 });
    // Fiado de 1000 já pago, sem outra dívida: reembolsa os 1000.
    expect(
      sales.voidRefundDue({
        nonCreditPaid: 0,
        balanceAfterVoidWithoutRefund: -1000,
      }),
    ).toEqual({ refundTotal: 1000, creditExcess: 1000 });
    // Fiado por pagar: sem reembolso.
    expect(
      sales.voidRefundDue({
        nonCreditPaid: 0,
        balanceAfterVoidWithoutRefund: 0,
      }),
    ).toEqual({ refundTotal: 0, creditExcess: 0 });
    // Outra dívida de 400 absorve parte do pago: excesso 600.
    expect(
      sales.voidRefundDue({
        nonCreditPaid: 0,
        balanceAfterVoidWithoutRefund: -600,
      }).refundTotal,
    ).toBe(600);
  });
});

describe('produto sensível (34/76)', () => {
  const before = {
    salePrice: 350,
    purchasePrice: 200,
    taxRate: 0,
    requiresPrescription: false,
  };

  it('deteta preço, custo, taxa e receita', () => {
    expect(products.sensitiveProductChanges(before, before)).toEqual([]);
    expect(
      products.sensitiveProductChanges(before, { ...before, salePrice: 1 }),
    ).toEqual(['preço de venda']);
    expect(
      products.sensitiveProductChanges(before, {
        ...before,
        requiresPrescription: true,
        taxRate: 15,
        purchasePrice: 100,
      }),
    ).toHaveLength(3);
  });
});

describe('receção contada (33)', () => {
  it('falta, excesso e exato face ao que falta receber', () => {
    expect(purchases.receiveLineDiscrepancy(5, 0, 5)).toBeNull();
    expect(purchases.receiveLineDiscrepancy(5, 0, 3)).toBe('short');
    expect(purchases.receiveLineDiscrepancy(5, 0, 6)).toBe('over');
    // Receção parcial anterior: faltam 2.
    expect(purchases.receiveLineDiscrepancy(5, 3, 2)).toBeNull();
    expect(purchases.receiveLineDiscrepancy(5, 3, 1)).toBe('short');
    expect(purchases.receiveLineDiscrepancy(5, 3, 3)).toBe('over');
  });
});
