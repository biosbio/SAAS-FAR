/**
 * Regras anti-fraude da venda, aplicadas no servidor.
 *
 * Os limites abaixo são os valores por omissão do produto; mudam-se aqui,
 * num só sítio. Quem vende não altera o preço: desconto é alteração de
 * preço e só o administrador da farmácia pode dar desconto (decisão do
 * dono, 2026-12-19). O técnico (vendedor) também não autoriza fiado.
 */

const MAX_DISCOUNT_PERCENT: Record<string, number> = {
  pharmacy_admin: 30,
  manager: 0,
  pharmacist: 0,
  technician: 0,
  support_operator: 0,
};

export function maxDiscountPercent(role: string): number {
  return MAX_DISCOUNT_PERCENT[role] ?? 0;
}

export function isBatchSellable(
  expiryDate: string | null,
  today: string,
): boolean {
  if (!expiryDate) return true;
  return expiryDate >= today;
}

export function validateDiscount(input: {
  role: string;
  subtotal: number;
  discount: number;
  reason?: string | null;
}): string | null {
  if (input.discount <= 0) return null;

  const limit = maxDiscountPercent(input.role);
  if (limit === 0) {
    return 'Este perfil não pode dar desconto. Peça a um gerente ou administrador.';
  }

  const maxAmount = Math.round(input.subtotal * limit) / 100;
  if (input.discount > maxAmount + 0.001) {
    return `Desconto acima do limite deste perfil (${limit}% do subtotal).`;
  }

  if (!input.reason || input.reason.trim().length < 5) {
    return 'Indique o motivo do desconto (mínimo 5 caracteres).';
  }

  return null;
}

const CREDIT_ROLES = new Set(['pharmacy_admin', 'manager', 'pharmacist']);

export function canAuthorizeCredit(role: string): boolean {
  return CREDIT_ROLES.has(role);
}

export function validateCredit(input: {
  role: string;
  customerId?: string | null;
  creditAmount: number;
  currentBalance: number;
  creditLimit: number;
}): string | null {
  if (input.creditAmount <= 0) return null;

  if (!input.customerId) {
    return 'Venda a fiado exige um cliente identificado.';
  }

  if (!canAuthorizeCredit(input.role)) {
    return 'Este perfil não pode autorizar fiado. Peça a um farmacêutico, gerente ou administrador.';
  }

  if (input.currentBalance + input.creditAmount > input.creditLimit + 0.001) {
    return 'Fiado acima do limite de fiado autorizado para este cliente.';
  }

  return null;
}

/**
 * Receita OPCIONAL (decisão do dono, 2026-12-22, realidade da Guiné-Bissau):
 * produto sujeito a receita continua assinalado, mas a venda nunca é
 * bloqueada por falta de receita — o cliente pode dizer o nome do remédio,
 * a quantidade e os miligramas exatos sem mostrar receita, ou apresentar
 * uma foto. Só se valida o que for preenchido; sem dados, a venda conclui
 * e fica registada como vendida sem receita apresentada (auditoria).
 */
export type PrescriptionPresentation =
  | 'not_required'
  | 'presented'
  | 'photo'
  | 'not_presented';

export function prescriptionPresentation(input: {
  needsPrescription: boolean;
  prescription?:
    | {
        doctorName?: string | null;
        doctorLicense?: string | null;
        issuedAt?: string | null;
        notes?: string | null;
        photoPresented?: boolean | null;
      }
    | null
    | undefined;
}): PrescriptionPresentation {
  if (!input.needsPrescription) return 'not_required';
  if (input.prescription?.photoPresented) return 'photo';
  const p = input.prescription;
  if (p?.doctorName?.trim() || p?.doctorLicense?.trim() || p?.issuedAt || p?.notes?.trim()) {
    return 'presented';
  }
  return 'not_presented';
}

export function validatePrescription(
  prescription:
    | {
        doctorName?: string | null;
        doctorLicense?: string | null;
        issuedAt?: string | null;
        notes?: string | null;
        photoPresented?: boolean | null;
      }
    | null
    | undefined,
  today: string,
): string | null {
  // Sem receita apresentada (ou só foto) vende na mesma.
  if (!prescription) return null;

  const doctorName = prescription.doctorName?.trim();
  if (doctorName && doctorName.length < 3) {
    return 'Nome do médico prescritor demasiado curto (mínimo 3 caracteres), ou deixe o campo vazio.';
  }

  if (prescription.issuedAt) {
    const issued = Date.parse(`${prescription.issuedAt}T00:00:00Z`);
    const now = Date.parse(`${today}T00:00:00Z`);
    if (Number.isNaN(issued) || Number.isNaN(now)) {
      return 'Data de emissão da receita inválida.';
    }
    if (prescription.issuedAt > today) {
      return 'A data de emissão da receita não pode ser futura.';
    }
  }

  return null;
}
