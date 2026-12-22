import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { crossSiteRejection } from '@/lib/guard';
import { createPharmacy } from '@/lib/onboarding';
import { getSession } from '@/lib/session';
import { SupportError } from '@/lib/support';
import { idSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  name: z.string().trim().min(2).max(120),
  legalName: z.string().trim().max(160).optional(),
  nif: z.string().trim().max(30).optional(),
  phone: z.string().trim().max(30).optional(),
  email: z.string().trim().email().max(160).optional().or(z.literal('')),
  addressLine: z.string().trim().max(200).optional(),
  city: z.string().trim().max(80).optional(),
  planId: idSchema,
  validUntil: z.string().min(8).max(40),
  adminName: z.string().trim().min(2).max(120),
  adminEmail: z.string().trim().email().max(160),
  adminPhone: z.string().trim().max(30).optional(),
  maxUsersOverride: z.number().int().min(1).max(500).nullable().optional(),
});

// Criar farmácia: só o suporte (dono), ao fechar a venda. Sem registo
// público. A senha temporária volta nesta resposta uma única vez.
export async function POST(request: NextRequest) {
  const cross = crossSiteRejection(request);
  if (cross) return cross;

  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: 'Sessão inválida.' }, { status: 401 });
  }
  if (session.user.role !== 'support_operator') {
    return NextResponse.json(
      { error: 'Apenas o suporte pode criar farmácias.' },
      { status: 403 },
    );
  }
  if (!session.mfaVerified || session.user.mustChangePassword) {
    return NextResponse.json(
      { error: 'Verifique o segundo fator antes de continuar.' },
      { status: 403 },
    );
  }

  const json = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Dados inválidos.' }, { status: 400 });
  }

  try {
    const created = await createPharmacy({
      operatorId: session.user.id,
      ...parsed.data,
      email: parsed.data.email || undefined,
    });
    return NextResponse.json({ ok: true, pharmacy: created }, { status: 201 });
  } catch (error) {
    if (error instanceof SupportError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('[support] falha ao criar farmácia');
    return NextResponse.json(
      { error: 'Não foi possível criar a farmácia.' },
      { status: 500 },
    );
  }
}
