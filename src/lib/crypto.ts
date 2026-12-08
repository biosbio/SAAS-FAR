import crypto from 'node:crypto';
import { env } from './env';

function key(): Buffer {
  const raw = env.TOTP_ENCRYPTION_KEY;
  const decoded = Buffer.from(raw, 'base64');

  if (decoded.length === 32) return decoded;

  // Aceita qualquer segredo com >= 16 caracteres: deriva 32 bytes.
  return crypto.createHash('sha256').update(raw).digest();
}

/** Cifra o segredo TOTP com AES-256-GCM. Formato: v1.iv.tag.cipher (base64url). */
export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  return [
    'v1',
    iv.toString('base64url'),
    tag.toString('base64url'),
    encrypted.toString('base64url'),
  ].join('.');
}

export function decryptSecret(payload: string): string {
  const [version, iv, tag, data] = payload.split('.');

  if (version !== 'v1' || !iv || !tag || !data) {
    throw new Error('Segredo TOTP em formato inválido.');
  }

  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key(),
    Buffer.from(iv, 'base64url'),
  );
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));

  return Buffer.concat([
    decipher.update(Buffer.from(data, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}

export function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}
