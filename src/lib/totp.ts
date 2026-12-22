import crypto from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** Gera um segredo base32 (20 bytes = 160 bits, padrão RFC 4226). */
export function generateSecret(size = 20): string {
  const buffer = crypto.randomBytes(size);
  let bits = 0;
  let value = 0;
  let output = '';

  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;

    while (bits >= 5) {
      output += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }

  if (bits > 0) {
    output += ALPHABET[(value << (5 - bits)) & 31];
  }

  return output;
}

export function base32Decode(input: string): Buffer {
  const clean = input.replace(/=+$/, '').replace(/\s+/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];

  for (const char of clean) {
    const index = ALPHABET.indexOf(char);
    if (index === -1) throw new Error('Segredo base32 inválido.');

    value = (value << 5) | index;
    bits += 5;

    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  return Buffer.from(bytes);
}

export function hotp(key: Buffer, counter: number, digits = 6): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));

  const hmac = crypto.createHmac('sha1', key).update(message).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    (hmac[offset + 1] << 16) |
    (hmac[offset + 2] << 8) |
    hmac[offset + 3];

  return String(binary % 10 ** digits).padStart(digits, '0');
}

export function totp(
  secret: string,
  time = Date.now(),
  step = 30,
  digits = 6,
): string {
  return hotp(base32Decode(secret), Math.floor(time / 1000 / step), digits);
}

/**
 * Verifica o código aceitando ±window passos e devolve o counter que
 * casou (ou null). Quem chama tem de gravar esse counter e recusar
 * qualquer código com counter <= ao último aceite — sem isso o mesmo
 * código de 6 dígitos é reutilizável (replay) dentro da janela.
 */
export function verifyTotpCounter(
  secret: string,
  code: string,
  window = 1,
  time = Date.now(),
  step = 30,
  digits = 6,
): number | null {
  const normalized = code.replace(/\D/g, '');
  if (normalized.length !== digits) return null;

  const key = base32Decode(secret);
  const counter = Math.floor(time / 1000 / step);
  const expected = Buffer.from(normalized);
  let matched: number | null = null;

  for (let offset = -window; offset <= window; offset += 1) {
    const candidate = Buffer.from(hotp(key, counter + offset, digits));
    if (
      candidate.length === expected.length &&
      crypto.timingSafeEqual(candidate, expected)
    ) {
      matched = counter + offset;
    }
  }

  return matched;
}

/** Verifica o código aceitando ±window passos (relógios ligeiramente desfasados). */
export function verifyTotp(
  secret: string,
  code: string,
  window = 1,
  time = Date.now(),
  step = 30,
  digits = 6,
): boolean {
  return verifyTotpCounter(secret, code, window, time, step, digits) !== null;
}

export function otpauthUrl(
  secret: string,
  account: string,
  issuer = 'SAAS-FAR',
): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: 'SHA1',
    digits: '6',
    period: '30',
  });

  return `otpauth://totp/${label}?${params.toString()}`;
}
