export const ROLE_LABELS: Record<string, string> = {
  pharmacy_admin: 'Administrador da farmácia',
  manager: 'Gerente',
  pharmacist: 'Farmacêutico',
  technician: 'Técnico de farmácia',
  support_operator: 'Suporte interno',
};

export function roleLabel(role: string): string {
  return ROLE_LABELS[role] ?? role;
}

export type Action =
  | 'sales.create'
  | 'sales.void'
  | 'payments.validate'
  | 'stock.manage'
  | 'products.price'
  | 'reports.view'
  | 'cash.close'
  | 'users.manage'
  | 'settings.manage'
  | 'support.access';

/**
 * products.price: preço de venda/compra, taxa e flag de receita são
 * alteração de preço/política — só o administrador (achado 34), tal como
 * o desconto. Gerente/farmacêutico gerem stock mas não preços.
 */
const MATRIX: Record<string, Action[]> = {
  pharmacy_admin: [
    'sales.create',
    'sales.void',
    'payments.validate',
    'stock.manage',
    'products.price',
    'reports.view',
    'cash.close',
    'users.manage',
    'settings.manage',
  ],
  manager: [
    'sales.create',
    'sales.void',
    'payments.validate',
    'stock.manage',
    'reports.view',
    'cash.close',
  ],
  pharmacist: [
    'sales.create',
    'stock.manage',
    'reports.view',
    'cash.close',
  ],
  technician: ['sales.create', 'cash.close'],
  support_operator: [],
};

export function can(role: string, action: Action): boolean {
  return MATRIX[role]?.includes(action) ?? false;
}

/** Ações que exigem sessão com 2FA verificado. */
export const MFA_REQUIRED_ACTIONS: Action[] = [
  'sales.void',
  'users.manage',
  'settings.manage',
];

export function requiresMfa(action: Action): boolean {
  return MFA_REQUIRED_ACTIONS.includes(action);
}
