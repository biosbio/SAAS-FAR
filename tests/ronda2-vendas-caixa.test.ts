import { beforeAll, describe, expect, it, vi } from 'vitest';

// Valores locais fictícios chegam para carregar as funções puras.
vi.stubEnv('DATABASE_URL', 'postgres://svc:svc@localhost:5432/saasfar');
vi.stubEnv('DATABASE_URL_APP', 'postgres://app:app@localhost:5432/saasfar');
vi.stubEnv('APP_SECRET', 'segredo-de-teste-com-mais-de-32-caracteres');
vi.stubEnv('TOTP_ENCRYPTION_KEY', Buffer.alloc(32, 7).toString('base64'));

type ProductsModule = typeof import('../src/lib/products');
type CashModule = typeof import('../src/lib/cash');
type CreditModule = typeof import('../src/lib/credit');
type ExportsModule = typeof import('../src/lib/exports');

let products: ProductsModule;
let cash: CashModule;
let credit: CreditModule;
let exportsModule: ExportsModule;

beforeAll(async () => {
  products = await import('../src/lib/products');
  cash = await import('../src/lib/cash');
  credit = await import('../src/lib/credit');
  exportsModule = await import('../src/lib/exports');
});

describe('identidade do produto só admin (reauditoria 1)', () => {
  const before = {
    name: 'Paracetamol 500mg',
    sku: 'PARA-500',
    barcode: '560000000001',
    salePrice: 350,
    purchasePrice: 200,
    taxRate: 0,
    requiresPrescription: false,
  };

  it('trocar barcode/SKU/nome é campo sensível', () => {
    expect(
      products.sensitiveProductChanges(before, {
        ...before,
        barcode: '560000000999',
      }),
    ).toEqual(['código de barras']);
    expect(
      products.sensitiveProductChanges(before, { ...before, sku: 'OUTRO' }),
    ).toEqual(['SKU']);
    expect(
      products.sensitiveProductChanges(before, {
        ...before,
        name: 'Antibiótico caro',
      }),
    ).toEqual(['nome']);
    expect(
      products.sensitiveProductChanges(before, { ...before, barcode: null }),
    ).toEqual(['código de barras']);
  });

  it('sem mexer na identidade nem no preço, nada sensível', () => {
    expect(products.sensitiveProductChanges(before, { ...before })).toEqual(
      [],
    );
    // Espaços à volta não são troca de identidade.
    expect(
      products.sensitiveProductChanges(before, {
        ...before,
        name: ' Paracetamol 500mg ',
        barcode: ' 560000000001 ',
      }),
    ).toEqual([]);
  });
});

describe('pagamento digital por validar (reauditoria 6)', () => {
  it('digital nasce pending; dinheiro e fiado confirmam', () => {
    for (const method of [
      'orange_money',
      'teletaku',
      'psi_cedeao',
      'card',
      'bank_transfer',
    ]) {
      expect(cash.initialPaymentStatus(method)).toBe('pending');
    }
    expect(cash.initialPaymentStatus('cash')).toBe('confirmed');
    expect(cash.initialPaymentStatus('credit')).toBe('confirmed');
  });
});

describe('rejeitar pagamento digital por validar (decisão do dono)', () => {
  it('motivo obrigatório com substância', () => {
    expect(cash.rejectionReasonError('')).toContain('motivo da rejeição');
    expect(cash.rejectionReasonError('   ')).toContain('motivo da rejeição');
    expect(cash.rejectionReasonError('não')).toContain('motivo da rejeição');
    expect(
      cash.rejectionReasonError('Referência não existe no Orange Money'),
    ).toBeNull();
  });

  it('venda com cliente vira fiado; sem cliente fica valor por cobrar', () => {
    expect(cash.rejectedSaleOutcome('cliente-1')).toBe('credit');
    expect(cash.rejectedSaleOutcome(null)).toBe('uncollected');
  });

  it('quem não valida pagamentos também não rejeita (antes da BD)', async () => {
    await expect(
      cash.rejectDigitalPayment({
        tenantId: 't',
        userId: 'u',
        role: 'technician',
        kind: 'sale',
        ownerId: 'v',
        paymentId: 'p',
        reason: 'Referência não existe no Orange Money',
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      cash.rejectDigitalPayment({
        tenantId: 't',
        userId: 'u',
        role: 'pharmacist',
        kind: 'customer',
        ownerId: 'c',
        paymentId: 'p',
        reason: 'Referência não existe no Orange Money',
      }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('sem motivo nem chega à BD, mesmo para gerente', async () => {
    await expect(
      cash.rejectDigitalPayment({
        tenantId: 't',
        userId: 'u',
        role: 'manager',
        kind: 'sale',
        ownerId: 'v',
        paymentId: 'p',
        reason: '  ',
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('lista de valores por cobrar escondida de quem não valida', async () => {
    await expect(
      cash.listUncollectedRejectedPayments('t', 'u', 'technician'),
    ).resolves.toEqual([]);
    await expect(
      cash.listUncollectedRejectedPayments('t', 'u', 'pharmacist'),
    ).resolves.toEqual([]);
  });
});

describe('saldo de fiado com lançamento compensatório (reauditoria 2)', () => {
  it('fórmula só baixa pagamentos confirmados e soma ajustes', () => {
    const sql = credit.customerBalanceSql();
    expect(sql).toContain("cp.status = 'confirmed'");
    expect(sql).toContain('customer_balance_adjustments');
    expect(credit.customerBalanceSql('$3')).toContain('s.id <> $3');
  });
});

describe('contagem cega: limite por utilizador e por sessão (reauditoria 3)', () => {
  it('tetos definidos e sessão acima do utilizador', () => {
    expect(cash.MAX_CLOSE_FAILURES).toBe(3);
    expect(cash.MAX_CLOSE_FAILURES_PER_SESSION).toBeGreaterThan(
      cash.MAX_CLOSE_FAILURES,
    );
  });
});

describe('clientes minimizados por papel (reauditoria 5)', () => {
  it('técnico não vê dívida/notas/limite; restantes papéis de balcão sim', () => {
    expect(credit.canSeeCustomerFinancials('technician')).toBe(false);
    expect(credit.canSeeCustomerFinancials('support_operator')).toBe(false);
    expect(credit.canSeeCustomerFinancials(undefined)).toBe(false);
    expect(credit.canSeeCustomerFinancials('pharmacist')).toBe(true);
    expect(credit.canSeeCustomerFinancials('manager')).toBe(true);
    expect(credit.canSeeCustomerFinancials('pharmacy_admin')).toBe(true);
  });
});

describe('exports com rate-limit (reauditoria 4)', () => {
  it('janela por utilizador devolve 429 com Retry-After', () => {
    const limiter = new exportsModule.ExportLimiter();
    const t0 = 1_000_000;
    for (let i = 0; i < exportsModule.EXPORT_LIMITS.maxPerUserWindow; i++) {
      limiter.acquire('tenant-a', 'user-1', t0 + i)();
    }
    try {
      limiter.acquire('tenant-a', 'user-1', t0 + 100);
      expect.unreachable('devia recusar');
    } catch (error) {
      expect(error).toBeInstanceOf(exportsModule.ExportError);
      const exportError = error as InstanceType<
        typeof exportsModule.ExportError
      >;
      expect(exportError.status).toBe(429);
      expect(exportError.retryAfterSeconds).toBeGreaterThan(0);
    }
    // Outro utilizador da mesma farmácia não é bloqueado pela janela.
    limiter.acquire('tenant-a', 'user-2', t0 + 100)();
    // Passada a janela, volta a poder exportar.
    limiter.acquire(
      'tenant-a',
      'user-1',
      t0 + exportsModule.EXPORT_LIMITS.windowMs + 1,
    )();
  });

  it('concorrência por farmácia e global limitada; release liberta', () => {
    const limiter = new exportsModule.ExportLimiter();
    const releases = [
      limiter.acquire('tenant-a', 'u1'),
      limiter.acquire('tenant-a', 'u2'),
    ];
    expect(() => limiter.acquire('tenant-a', 'u3')).toThrowError(
      /exportações a decorrer/,
    );
    // Outra farmácia ainda entra até ao teto global.
    releases.push(limiter.acquire('tenant-b', 'u1'));
    releases.push(limiter.acquire('tenant-c', 'u1'));
    expect(() => limiter.acquire('tenant-d', 'u1')).toThrowError(
      /exportações a decorrer/,
    );
    releases[0]();
    releases[0](); // release duplo não liberta lugares dos outros
    limiter.acquire('tenant-a', 'u3')();
    for (const release of releases.slice(1)) release();
  });
});
