import bcrypt from 'bcryptjs';

const COST = 12;

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, COST);
}

export async function verifyPassword(
  plain: string,
  hash: string,
): Promise<boolean> {
  try {
    return await bcrypt.compare(plain, hash);
  } catch {
    return false;
  }
}

/** Devolve a primeira regra violada, ou null se a palavra-passe for aceitável. */
export function passwordPolicy(password: string): string | null {
  if (password.length < 12) {
    return 'A palavra-passe deve ter pelo menos 12 caracteres.';
  }
  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password)) {
    return 'A palavra-passe deve ter maiúsculas e minúsculas.';
  }
  if (!/\d/.test(password)) {
    return 'A palavra-passe deve incluir pelo menos um número.';
  }
  return null;
}
