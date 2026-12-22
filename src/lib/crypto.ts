import crypto from 'node:crypto';
import { env } from './env';

/**
 * Chaves TOTP: 32 bytes aleatórios em base64, nunca derivadas de um
 * segredo curto (um SHA-256 único tornava a chave adivinhável a partir
 * da BD exposta) e nunca o placeholder publicado no .env.example.
 *
 * Rotação: TOTP_ENCRYPTION_KEY é a chave atual (cifra tudo o que é novo,
 * formato v2 com id da chave); TOTP_ENCRYPTION_KEY_PREVIOUS, quando
 * definida, só decifra segredos antigos durante a janela de rotação.
 * No verify com sucesso o segredo é re-cifrado com a chave atual
 * (ver mfa-guard), por isso a chave antiga pode sair depois de todos
 * entrarem uma vez — ou após reset de MFA de quem não entrou.
 */

const PLACEHOLDERS = new Set([
  'base64-de-32-bytes-aleatorios-obrigatorio',
  'changeme',
  'change-me',
]);

function decodeKey(raw: string | undefined, name: string): Buffer | null {
  if (!raw) return null;
  if (PLACEHOLDERS.has(raw.trim().toLowerCase())) {
    throw new Error(`${name} ainda é o placeholder publicado; gere uma chave real.`);
  }
  const decoded = Buffer.from(raw, 'base64');
  if (decoded.length !== 32) {
    throw new Error(`${name} tem de ser base64 de 32 bytes aleatórios.`);
  }
  // 32 bytes aleatórios têm ~28 valores distintos; uma chave humana
  // repetida/preenchida tem poucos. Recusar o obviamente fraco.
  if (new Set(decoded).size < 12) {
    throw new Error(`${name} parece fraca; use 32 bytes aleatórios (openssl rand -base64 32).`);
  }
  return decoded;
}

function currentKey(): Buffer {
  const decoded = decodeKey(env.TOTP_ENCRYPTION_KEY, 'TOTP_ENCRYPTION_KEY');
  if (!decoded) throw new Error('TOTP_ENCRYPTION_KEY em falta.');
  return decoded;
}

function previousKey(): Buffer | null {
  return decodeKey(
    process.env.TOTP_ENCRYPTION_KEY_PREVIOUS,
    'TOTP_ENCRYPTION_KEY_PREVIOUS',
  );
}

function keyId(key: Buffer): string {
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 8);
}

/** Cifra o segredo TOTP com AES-256-GCM. Formato: v2.<keyId>.iv.tag.cipher. */
export function encryptSecret(plain: string): string {
  const key = currentKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  return [
    'v2',
    keyId(key),
    iv.toString('base64url'),
    tag.toString('base64url'),
    encrypted.toString('base64url'),
  ].join('.');
}

function tryDecrypt(key: Buffer, iv: string, tag: string, data: string): string {
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(iv, 'base64url'),
  );
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(data, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}

export function decryptSecret(payload: string): string {
  const parts = payload.split('.');
  const current = currentKey();
  const previous = previousKey();

  if (parts[0] === 'v2' && parts.length === 5) {
    const [, id, iv, tag, data] = parts;
    const key =
      id === keyId(current)
        ? current
        : previous && id === keyId(previous)
          ? previous
          : null;
    if (!key) throw new Error('Segredo TOTP cifrado com chave desconhecida.');
    return tryDecrypt(key, iv, tag, data);
  }

  // v1 (sem id): tentar a atual e, na janela de rotação, a anterior.
  if (parts[0] === 'v1' && parts.length === 4) {
    const [, iv, tag, data] = parts;
    try {
      return tryDecrypt(current, iv, tag, data);
    } catch (error) {
      if (!previous) throw error;
      return tryDecrypt(previous, iv, tag, data);
    }
  }

  throw new Error('Segredo TOTP em formato inválido.');
}

/** True se o segredo não está cifrado com a chave atual (re-cifrar no verify). */
export function secretNeedsReencrypt(payload: string): boolean {
  const parts = payload.split('.');
  return !(parts[0] === 'v2' && parts[1] === keyId(currentKey()));
}

/** Assinatura HMAC com o segredo da aplicação (não recalculável sem ele). */
export function hmacSign(value: string): string {
  return crypto
    .createHmac('sha256', env.APP_SECRET)
    .update(value)
    .digest('hex');
}

export function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}
