import { describe, expect, it } from 'vitest';
import { passwordPolicy } from '../src/lib/password';
import { can, requiresMfa, roleLabel } from '../src/lib/rbac';
import { formatNumber, formatXof } from '../src/lib/format';

describe('política de palavras-passe', () => {
  it('exige pelo menos 12 caracteres', () => {
    expect(passwordPolicy('Abc1')).toMatch(/12 caracteres/);
  });

  it('exige maiúsculas e minúsculas', () => {
    expect(passwordPolicy('abcdefghij1k')).toMatch(/maiúsculas e minúsculas/);
  });

  it('exige um número', () => {
    expect(passwordPolicy('Abcdefghijkl')).toMatch(/número/);
  });

  it('aceita uma palavra-passe forte', () => {
    expect(passwordPolicy('Demo!Admin2026')).toBeNull();
  });
});

describe('RBAC', () => {
  it('o administrador pode tudo o que a matriz define', () => {
    expect(can('pharmacy_admin', 'sales.void')).toBe(true);
    expect(can('pharmacy_admin', 'users.manage')).toBe(true);
  });

  it('o técnico só pode registar vendas', () => {
    expect(can('technician', 'sales.create')).toBe(true);
    expect(can('technician', 'sales.void')).toBe(false);
    expect(can('technician', 'stock.manage')).toBe(false);
  });

  it('o suporte não tem permissões operacionais', () => {
    expect(can('support_operator', 'sales.create')).toBe(false);
    expect(can('support_operator', 'reports.view')).toBe(false);
  });

  it('papéis desconhecidos não têm permissões', () => {
    expect(can('intruso', 'sales.create')).toBe(false);
  });

  it('anulações e gestão exigem 2FA', () => {
    expect(requiresMfa('sales.void')).toBe(true);
    expect(requiresMfa('sales.create')).toBe(false);
  });

  it('traduz os papéis conhecidos', () => {
    expect(roleLabel('pharmacist')).toBe('Farmacêutico');
    expect(roleLabel('outro')).toBe('outro');
  });
});

describe('formatação', () => {
  it('formata francos CFA sem casas decimais', () => {
    const value = formatXof('12500');
    expect(value).toMatch(/12\s?500/);
    expect(value).not.toMatch(/[,.]00/);
  });

  it('tolera valores inválidos', () => {
    expect(formatXof(null)).toMatch(/^0/);
    expect(formatNumber(Number.NaN)).toBe('0');
  });
});
