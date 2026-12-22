import { describe, expect, it } from 'vitest';
import {
  isBatchSellable,
  maxDiscountPercent,
  validateCredit,
  validateDiscount,
  prescriptionPresentation,
  validatePrescription,
} from '../src/lib/sale-rules';
import { escapeCsvCell } from '../src/lib/csv';

describe('lotes e validade', () => {
  it('lote expirado não é vendável', () => {
    expect(isBatchSellable('2026-12-18', '2026-12-19')).toBe(false);
  });

  it('lote que expira hoje e lote sem validade são vendáveis', () => {
    expect(isBatchSellable('2026-12-19', '2026-12-19')).toBe(true);
    expect(isBatchSellable(null, '2026-12-19')).toBe(true);
  });
});

describe('desconto por papel', () => {
  it('só o administrador dá desconto', () => {
    expect(maxDiscountPercent('technician')).toBe(0);
    expect(maxDiscountPercent('manager')).toBe(0);
    expect(maxDiscountPercent('pharmacist')).toBe(0);
    expect(maxDiscountPercent('pharmacy_admin')).toBe(30);
    expect(
      validateDiscount({
        role: 'technician',
        subtotal: 1000,
        discount: 100,
        reason: 'cliente conhecido',
      }),
    ).toMatch(/não pode dar desconto/);
  });

  it('desconto acima do limite do papel é recusado', () => {
    expect(
      validateDiscount({
        role: 'pharmacy_admin',
        subtotal: 1000,
        discount: 400,
        reason: 'promoção',
      }),
    ).toMatch(/limite/);
  });

  it('desconto exige motivo registado', () => {
    expect(
      validateDiscount({
        role: 'pharmacy_admin',
        subtotal: 1000,
        discount: 100,
        reason: '',
      }),
    ).toMatch(/motivo/);
  });

  it('desconto dentro do limite e com motivo passa', () => {
    expect(
      validateDiscount({
        role: 'pharmacy_admin',
        subtotal: 1000,
        discount: 100,
        reason: 'promoção autorizada',
      }),
    ).toBeNull();
    expect(
      validateDiscount({
        role: 'technician',
        subtotal: 1000,
        discount: 0,
      }),
    ).toBeNull();
  });
});

describe('fiado', () => {
  it('fiado sem cliente é recusado', () => {
    expect(
      validateCredit({
        role: 'manager',
        customerId: null,
        creditAmount: 500,
        currentBalance: 0,
        creditLimit: 10000,
      }),
    ).toMatch(/cliente/);
  });

  it('técnico não autoriza fiado', () => {
    expect(
      validateCredit({
        role: 'technician',
        customerId: 'c1',
        creditAmount: 500,
        currentBalance: 0,
        creditLimit: 10000,
      }),
    ).toMatch(/não pode autorizar fiado/);
  });

  it('fiado acima do limite do cliente é recusado', () => {
    expect(
      validateCredit({
        role: 'manager',
        customerId: 'c1',
        creditAmount: 600,
        currentBalance: 500,
        creditLimit: 1000,
      }),
    ).toMatch(/limite de fiado/);
  });

  it('cliente sem limite autorizado não compra a fiado', () => {
    expect(
      validateCredit({
        role: 'pharmacy_admin',
        customerId: 'c1',
        creditAmount: 100,
        currentBalance: 0,
        creditLimit: 0,
      }),
    ).toMatch(/limite de fiado/);
  });

  it('fiado dentro do limite passa', () => {
    expect(
      validateCredit({
        role: 'pharmacist',
        customerId: 'c1',
        creditAmount: 400,
        currentBalance: 500,
        creditLimit: 1000,
      }),
    ).toBeNull();
  });
});

describe('receita médica opcional', () => {
  const today = '2026-12-19';

  it('vende sem receita apresentada (nome/quantidade/miligramas ditos)', () => {
    expect(validatePrescription(null, today)).toBeNull();
    expect(validatePrescription(undefined, today)).toBeNull();
    expect(validatePrescription({}, today)).toBeNull();
    expect(
      prescriptionPresentation({ needsPrescription: true, prescription: null }),
    ).toBe('not_presented');
  });

  it('vende com foto da receita, sem dados', () => {
    expect(validatePrescription({ photoPresented: true }, today)).toBeNull();
    expect(
      prescriptionPresentation({
        needsPrescription: true,
        prescription: { photoPresented: true },
      }),
    ).toBe('photo');
  });

  it('vende com dados completos ou parciais válidos', () => {
    expect(
      validatePrescription(
        { doctorName: 'Dr. X', doctorLicense: 'OMB-1', issuedAt: '2026-12-01' },
        today,
      ),
    ).toBeNull();
    expect(validatePrescription({ doctorName: 'Dr. X' }, today)).toBeNull();
    expect(validatePrescription({ issuedAt: '2026-12-01' }, today)).toBeNull();
    expect(
      prescriptionPresentation({
        needsPrescription: true,
        prescription: { doctorName: 'Dr. X' },
      }),
    ).toBe('presented');
  });

  it('parcial inválido é recusado sem obrigar aos restantes', () => {
    expect(validatePrescription({ doctorName: 'Dr' }, today)).toMatch(/curto/);
    expect(validatePrescription({ issuedAt: '2027-01-01' }, today)).toMatch(
      /futura/,
    );
    expect(validatePrescription({ issuedAt: 'não-é-data' }, today)).toMatch(
      /inválida/,
    );
  });

  it('produto sem receita não exige nada', () => {
    expect(
      prescriptionPresentation({ needsPrescription: false, prescription: null }),
    ).toBe('not_required');
  });
});

describe('exportação CSV', () => {
  it('neutraliza fórmulas do Excel', () => {
    expect(escapeCsvCell('=2+2')).toBe("'=2+2");
    expect(escapeCsvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(escapeCsvCell('Paracetamol')).toBe('Paracetamol');
  });
});
