import bcrypt from 'bcryptjs';

const COST = 12;

/**
 * O bcrypt ignora tudo depois dos 72 bytes: sem este teto, duas
 * palavras-passe que só diferem no sufixo seriam a mesma credencial
 * (rodar só o sufixo não revogava o conhecimento da antiga).
 */
export const MAX_PASSWORD_BYTES = 72;

export function passwordByteLength(password: string): number {
  return Buffer.byteLength(password, 'utf8');
}

/**
 * Teto de operações bcrypt simultâneas neste processo (verificação e
 * hash): o bcrypt é a parte cara do login/reauth e uma rajada paralela
 * não pode transformar o servidor num oráculo de CPU para todas as
 * farmácias. A aquisição é SÍNCRONA — verificar e incrementar na mesma
 * volta do event loop, sem nenhum await entre os dois. (A versão
 * anterior verificava o contador, fazia awaits à BD e só depois
 * incrementava: a rajada inteira passava pela verificação.)
 * Devolve a função de libertação, ou null se o teto estiver cheio.
 */
export const MAX_CONCURRENT_BCRYPT = 4;
let activeBcrypt = 0;

export function tryAcquireBcryptSlot(): (() => void) | null {
  if (activeBcrypt >= MAX_CONCURRENT_BCRYPT) return null;
  activeBcrypt += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeBcrypt -= 1;
  };
}

export async function hashPassword(plain: string): Promise<string> {
  if (passwordByteLength(plain) > MAX_PASSWORD_BYTES) {
    throw new Error('Palavra-passe demasiado longa para bcrypt (72 bytes).');
  }
  return bcrypt.hash(plain, COST);
}

export async function verifyPassword(
  plain: string,
  hash: string,
): Promise<boolean> {
  // Recusar >72 bytes também na verificação: aceitar truncado criaria
  // o bypass do sufixo contra hashes antigos criados sem o teto.
  if (passwordByteLength(plain) > MAX_PASSWORD_BYTES) return false;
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
  if (passwordByteLength(password) > MAX_PASSWORD_BYTES) {
    return 'A palavra-passe deve ter no máximo 72 bytes (o bcrypt ignora o resto).';
  }
  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password)) {
    return 'A palavra-passe deve ter maiúsculas e minúsculas.';
  }
  if (!/\d/.test(password)) {
    return 'A palavra-passe deve incluir pelo menos um número.';
  }
  return null;
}
