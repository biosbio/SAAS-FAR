import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { guard, isFailure } from '@/lib/guard';
import { SettingsError, updateTenantSettings } from '@/lib/settings';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  name: z.string().min(2).max(200),
  legalName: z.string().max(200).nullish(),
  nif: z.string().max(40).nullish(),
  phone: z.string().max(40).nullish(),
  email: z.string().max(200).nullish(),
  addressLine: z.string().max(300).nullish(),
  city: z.string().max(100).nullish(),
  region: z.string().max(100).nullish(),
  locale: z.enum(['pt', 'en', 'fr']).optional(),
  primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  invoiceFooter: z.string().max(500).nullish(),
});

export async function PUT(request: NextRequest) {
  const result = await guard('settings.manage');

  if (isFailure(result)) return result.response;

  const json = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(json);

  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Dados da farmácia inválidos.' },
      { status: 400 },
    );
  }

  try {
    await updateTenantSettings({
      tenantId: result.session.user.tenantId,
      userId: result.session.user.id,
      actorRole: result.session.user.role,
      ...parsed.data,
    });

    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof SettingsError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }

    console.error('[settings] falha ao guardar', error);
    return NextResponse.json(
      { error: 'Não foi possível guardar as configurações.' },
      { status: 500 },
    );
  }
}
