import { describe, expect, it } from 'vitest';
import { httpsRedirectUrl } from '../src/proxy';

const base = {
  protocol: 'http:',
  host: 'farmacia.exemplo.gw',
  forwardedProto: null,
  trustProxy: false,
  isProduction: true,
  url: 'http://farmacia.exemplo.gw/dashboard/vendas?x=1',
};

describe('HTTPS sempre', () => {
  it('produção HTTP público redireciona para HTTPS', () => {
    expect(httpsRedirectUrl(base)).toBe(
      'https://farmacia.exemplo.gw/dashboard/vendas?x=1',
    );
  });

  it('HTTPS não redireciona', () => {
    expect(httpsRedirectUrl({ ...base, protocol: 'https:' })).toBeNull();
  });

  it('localhost fica de fora (desenvolvimento)', () => {
    expect(
      httpsRedirectUrl({ ...base, host: 'localhost:3000' }),
    ).toBeNull();
    expect(
      httpsRedirectUrl({ ...base, host: '127.0.0.1:3000' }),
    ).toBeNull();
  });

  it('desenvolvimento não redireciona', () => {
    expect(httpsRedirectUrl({ ...base, isProduction: false })).toBeNull();
  });

  it('atrás de proxy de confiança lê X-Forwarded-Proto', () => {
    expect(
      httpsRedirectUrl({
        ...base,
        trustProxy: true,
        forwardedProto: 'https',
      }),
    ).toBeNull();
    expect(
      httpsRedirectUrl({
        ...base,
        protocol: 'https:',
        trustProxy: true,
        forwardedProto: 'http',
      }),
    ).toContain('https://');
  });

  it('sem proxy de confiança ignora X-Forwarded-Proto forjado', () => {
    expect(
      httpsRedirectUrl({ ...base, forwardedProto: 'https' }),
    ).toContain('https://');
  });
});
