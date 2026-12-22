import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import {
  BrandingError,
  decodeLogoDataUrl,
  removeTenantLogo,
  setTenantPalette,
  uploadTenantLogo,
} from '@/lib/branding';
import { guard, isFailure } from '@/lib/guard';

export const dynamic = 'force-dynamic';

function fail(error: unknown) {
  if (error instanceof BrandingError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  console.error('[branding] falha', error);
  return NextResponse.json(
    { error: 'Não foi possível guardar a identidade visual.' },
    { status: 500 },
  );
}

const paletteSchema = z.object({ paletteId: z.string().max(60).nullable() });

export async function PUT(request: NextRequest) {
  const result = await guard('settings.manage');
  if (isFailure(result)) return result.response;
  const parsed = paletteSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'Paleta inválida.' }, { status: 400 });
  }
  try {
    await setTenantPalette({
      tenantId: result.session.user.tenantId,
      userId: result.session.user.id,
      role: result.session.user.role,
      paletteId: parsed.data.paletteId,
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return fail(error);
  }
}

const logoSchema = z.object({ dataUrl: z.string().max(900_000) });

export async function POST(request: NextRequest) {
  const result = await guard('settings.manage');
  if (isFailure(result)) return result.response;
  const parsed = logoSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'Imagem inválida ou demasiado grande.' }, { status: 400 });
  }
  try {
    const { version } = await uploadTenantLogo({
      tenantId: result.session.user.tenantId,
      userId: result.session.user.id,
      role: result.session.user.role,
      bytes: decodeLogoDataUrl(parsed.data.dataUrl),
    });
    return NextResponse.json({ ok: true, version });
  } catch (error) {
    return fail(error);
  }
}

export async function DELETE() {
  const result = await guard('settings.manage');
  if (isFailure(result)) return result.response;
  try {
    await removeTenantLogo({
      tenantId: result.session.user.tenantId,
      userId: result.session.user.id,
      role: result.session.user.role,
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return fail(error);
  }
}
