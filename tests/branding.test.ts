import { beforeAll, describe, expect, it } from 'vitest';

process.env.DATABASE_URL =
  'postgres://saasfar_service:teste@localhost:5433/saasfar';
process.env.DATABASE_URL_APP =
  'postgres://saasfar_app:teste@localhost:5433/saasfar';
process.env.APP_SECRET = 'teste-teste-teste-teste-teste-32';
process.env.TOTP_ENCRYPTION_KEY = Buffer.from(
  Array.from({ length: 32 }, (_, i) => i * 3 + 7),
).toString('base64');

type Branding = typeof import('../src/lib/branding');
let b: Branding;
beforeAll(async () => {
  b = await import('../src/lib/branding');
});

function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

describe('identidade visual', () => {
  it('paletas curadas, nomes PT, contraste branco/600 >= 4.5', () => {
    expect(b.PALETTES.length).toBeGreaterThanOrEqual(8);
    for (const p of b.PALETTES) {
      const ratio = 1.05 / (luminance(p.shades['600']) + 0.05);
      expect(ratio, p.id).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('sem escolha cai no padrão SAAS-FAR; inválida também', () => {
    expect(b.findPalette(null).id).toBe(b.DEFAULT_PALETTE_ID);
    expect(b.findPalette('nao-existe').id).toBe(b.DEFAULT_PALETTE_ID);
    expect(b.isValidPaletteId('azul-confianca')).toBe(true);
    expect(b.isValidPaletteId('#ff0000')).toBe(false);
  });

  it('logo válido por conteúdo: png/jpeg/webp/svg', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
    expect(b.validateLogo(png).mime).toBe('image/png');
    expect(b.validateLogo(Buffer.from([0xff, 0xd8, 0xff, 0xe0])).mime).toBe('image/jpeg');
    expect(
      b.validateLogo(Buffer.from('RIFFxxxxWEBP', 'ascii')).mime,
    ).toBe('image/webp');
    expect(
      b.validateLogo(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>')).mime,
    ).toBe('image/svg+xml');
  });

  it('logo recusado: tipo falso, grande, svg com script/evento/externo', () => {
    expect(() => b.validateLogo(Buffer.from('MZ executável'))).toThrow();
    expect(() =>
      b.validateLogo(Buffer.alloc(b.LOGO_MAX_BYTES + 1, 0x89)),
    ).toThrow(/demasiado grande/);
    for (const evil of [
      '<svg><script>alert(1)</script></svg>',
      '<svg onload="alert(1)"></svg>',
      '<svg><a href="https://evil.example">x</a></svg>',
      '<svg><foreignObject/></svg>',
    ]) {
      expect(() => b.validateLogo(Buffer.from(evil)), evil).toThrow();
    }
  });

  it('só pharmacy_admin muda identidade (gerente/técnico/suporte recusados)', async () => {
    for (const role of ['manager', 'pharmacist', 'technician', 'support_operator']) {
      await expect(
        b.setTenantPalette({ tenantId: 'x', userId: 'y', role, paletteId: 'azul-confianca' }),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        b.removeTenantLogo({ tenantId: 'x', userId: 'y', role }),
      ).rejects.toMatchObject({ status: 403 });
    }
    await expect(
      b.setTenantPalette({
        tenantId: 'x', userId: 'y', role: 'pharmacy_admin', paletteId: 'cor-livre',
      }),
    ).rejects.toThrow(/Paleta desconhecida/);
  });

  it('data URL de logo: aceita imagem, recusa resto', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(
      b.decodeLogoDataUrl(`data:image/png;base64,${png.toString('base64')}`),
    ).toEqual(png);
    expect(() => b.decodeLogoDataUrl('data:text/html;base64,PHNjcmlwdD4=')).toThrow();
  });
});
