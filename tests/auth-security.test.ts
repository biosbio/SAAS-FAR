import { describe, expect, it, vi } from 'vitest';
import {
  hashPassword,
  passwordPolicy,
  verifyPassword,
} from '../src/lib/password';
import { generateSecret, totp, verifyTotpCounter } from '../src/lib/totp';

describe('bcrypt 72 bytes', () => {
  it('recusa palavras-passe acima de 72 bytes na política', () => {
    const longa = `Aa1${'x'.repeat(80)}`;
    expect(passwordPolicy(longa)).toMatch(/72 bytes/);
    // Multibyte conta em bytes, não caracteres.
    expect(passwordPolicy(`Aa1${'á'.repeat(40)}`)).toMatch(/72 bytes/);
  });

  it('verificação não aceita truncagem (sufixo diferente)', async () => {
    const base = `Aa1${'x'.repeat(69)}`; // 72 bytes
    const hash = await hashPassword(base);
    expect(await verifyPassword(base, hash)).toBe(true);
    expect(await verifyPassword(`${base}diferente`, hash)).toBe(false);
  });
});

describe('TOTP anti-replay (counter)', () => {
  it('devolve o counter que casou e rejeita código errado', () => {
    const secret = generateSecret();
    const time = 1_700_000_000_000;
    const counter = verifyTotpCounter(secret, totp(secret, time), 1, time);
    expect(counter).toBe(Math.floor(time / 1000 / 30));
    expect(verifyTotpCounter(secret, '000000', 1, time + 5 * 60_000)).toBeNull();
  });
});

describe('chave TOTP: placeholder, fraca e rotação', () => {
  const keyA = Buffer.from(Array.from({length:32},(_,i)=>(i*37+11)%256));
  const keyB = Buffer.from(Array.from({length:32},(_,i)=>(i*91+7)%256));

  async function loadCrypto(env: Record<string, string>) {
    vi.resetModules();
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    return import('../src/lib/crypto');
  }

  it('cifra em v2 com id da chave e decifra', async () => {
    const crypto = await loadCrypto({
      DATABASE_URL: 'postgres://servico_login:segredo@localhost:5432/saasfar',
      DATABASE_URL_APP: 'postgres://app_login:segredo@localhost:5432/saasfar',
      APP_SECRET: 'segredo-de-teste-com-mais-de-32-caracteres!!',
      TOTP_ENCRYPTION_KEY: keyA.toString('base64'),
      TOTP_ENCRYPTION_KEY_PREVIOUS: '',
    });
    const enc = crypto.encryptSecret('JBSWY3DPEHPK3PXP');
    expect(enc.startsWith('v2.')).toBe(true);
    expect(crypto.decryptSecret(enc)).toBe('JBSWY3DPEHPK3PXP');
    expect(crypto.secretNeedsReencrypt(enc)).toBe(false);
  });

  it('rotação: chave anterior decifra e marca para re-cifrar', async () => {
    const antes = await loadCrypto({
      DATABASE_URL: 'postgres://servico_login:segredo@localhost:5432/saasfar',
      DATABASE_URL_APP: 'postgres://app_login:segredo@localhost:5432/saasfar',
      APP_SECRET: 'segredo-de-teste-com-mais-de-32-caracteres!!',
      TOTP_ENCRYPTION_KEY: keyA.toString('base64'),
      TOTP_ENCRYPTION_KEY_PREVIOUS: '',
    });
    const encAntigo = antes.encryptSecret('JBSWY3DPEHPK3PXP');

    const depois = await loadCrypto({
      DATABASE_URL: 'postgres://servico_login:segredo@localhost:5432/saasfar',
      DATABASE_URL_APP: 'postgres://app_login:segredo@localhost:5432/saasfar',
      APP_SECRET: 'segredo-de-teste-com-mais-de-32-caracteres!!',
      TOTP_ENCRYPTION_KEY: keyB.toString('base64'),
      TOTP_ENCRYPTION_KEY_PREVIOUS: keyA.toString('base64'),
    });
    expect(depois.decryptSecret(encAntigo)).toBe('JBSWY3DPEHPK3PXP');
    expect(depois.secretNeedsReencrypt(encAntigo)).toBe(true);
    const encNovo = depois.encryptSecret(depois.decryptSecret(encAntigo));
    expect(depois.secretNeedsReencrypt(encNovo)).toBe(false);
  });

  it('recusa chave fraca repetida', async () => {
    const crypto = await loadCrypto({
      DATABASE_URL: 'postgres://servico_login:segredo@localhost:5432/saasfar',
      DATABASE_URL_APP: 'postgres://app_login:segredo@localhost:5432/saasfar',
      APP_SECRET: 'segredo-de-teste-com-mais-de-32-caracteres!!',
      TOTP_ENCRYPTION_KEY: Buffer.alloc(32, 65).toString('base64'),
      TOTP_ENCRYPTION_KEY_PREVIOUS: '',
    });
    expect(() => crypto.encryptSecret('x')).toThrow(/fraca/);
  });
});
