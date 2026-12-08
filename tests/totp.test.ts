import { describe, expect, it } from 'vitest';
import {
  base32Decode,
  generateSecret,
  hotp,
  otpauthUrl,
  totp,
  verifyTotp,
} from '../src/lib/totp';

describe('TOTP', () => {
  it('gera segredos base32 com 32 caracteres (160 bits)', () => {
    const secret = generateSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Decode(secret)).toHaveLength(20);
  });

  it('gera segredos diferentes em cada chamada', () => {
    expect(generateSecret()).not.toBe(generateSecret());
  });

  it('reproduz o vetor de teste do RFC 6238 (SHA1, 8 dígitos)', () => {
    const key = Buffer.from('12345678901234567890');
    const at = (seconds: number) => hotp(key, Math.floor(seconds / 30), 8);
    expect(at(59)).toBe('94287082');
    expect(at(1111111109)).toBe('07081804');
    expect(at(1234567890)).toBe('89005924');
  });

  it('valida o código do passo atual', () => {
    const secret = generateSecret();
    expect(verifyTotp(secret, totp(secret))).toBe(true);
  });

  it('aceita um passo de tolerância para relógios desfasados', () => {
    const secret = generateSecret();
    const past = Date.now() - 30_000;
    expect(verifyTotp(secret, totp(secret, past))).toBe(true);
  });

  it('rejeita códigos fora da janela e formatos inválidos', () => {
    const secret = generateSecret();
    expect(verifyTotp(secret, '000000', 1, Date.now() + 5 * 60_000)).toBe(false);
    expect(verifyTotp(secret, '12345')).toBe(false);
    expect(verifyTotp(secret, 'abcdef')).toBe(false);
  });

  it('constrói o URL otpauth com os parâmetros padrão', () => {
    const url = otpauthUrl('ABC234', 'admin@demo.gw');
    expect(url.startsWith('otpauth://totp/SAAS-FAR%3Aadmin%40demo.gw?')).toBe(true);
    expect(url).toContain('secret=ABC234');
    expect(url).toContain('period=30');
  });
});
