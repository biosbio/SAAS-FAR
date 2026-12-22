import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { insertAudit } from '@/lib/audit';
import { encryptSecret } from '@/lib/crypto';
import { servicePool } from '@/lib/db';
import {
  clientIp,
  crossSiteRejection,
  readJsonBody,
} from '@/lib/guard';
import {
  claimMfaAttempt,
  requireEnrollmentReauth,
  resolveAttempt,
} from '@/lib/mfa-guard';
import { getSession } from '@/lib/session';
import { generateSecret, otpauthUrl } from '@/lib/totp';

export const dynamic = 'force-dynamic';

const bodySchema = z
  .object({ currentPassword: z.string().min(1).max(200).optional() })
  .nullable();

export async function POST(request: NextRequest) {
  const crossSite = crossSiteRejection(request);
  if (crossSite) return crossSite;

  const body = await readJsonBody(request, 4096);
  if (!body.ok) return body.response;
  const parsed = bodySchema.safeParse(body.value);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Dados inválidos.' }, { status: 400 });
  }

  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: 'Sessão inválida.' }, { status: 401 });
  }
  if (session.user.mfaEnabled) {
    return NextResponse.json(
      { error: 'A autenticação em dois passos já está ativa.' },
      { status: 409 },
    );
  }

  // Enrollment exige SEMPRE a palavra-passe atual, sem janela de
  // sessão nova: sessão roubada/terminal esquecido não inscreve o
  // fator do atacante.
  const reauth = await requireEnrollmentReauth({
    userId: session.user.id,
    tenantId: session.user.tenantId,
    role: session.user.role,
    email: session.user.email,
    currentPassword: parsed.data?.currentPassword,
    ip: clientIp(request),
    userAgent: request.headers.get('user-agent'),
  });
  if (!reauth.ok) {
    return NextResponse.json(
      { error: reauth.message, reauthRequired: true },
      { status: reauth.status },
    );
  }

  // Setup repetido conta para o mesmo bucket do verify/enable:
  // substituir o segredo em loop tem teto por (conta, IP).
  const claim = await claimMfaAttempt({
    userId: session.user.id,
    email: session.user.email,
    ip: clientIp(request),
  });
  if (!claim.allowed) {
    return NextResponse.json(
      { error: 'Demasiadas tentativas. Tente novamente em 15 minutos.' },
      { status: 423 },
    );
  }

  const secret = generateSecret();

  // Segredo novo + resolução da reserva + auditoria numa transação,
  // condicional a MFA ainda desligado e à palavra-passe provada:
  // setup em voo não substitui um fator já ativado nem completa
  // depois de um reset. O counter anti-replay recomeça com o segredo
  // novo (códigos do segredo antigo não valem para este).
  const client = await servicePool().connect();
  try {
    await client.query('BEGIN');
    const updated = await client.query(
      `UPDATE users
          SET mfa_secret_enc = $1, totp_last_counter = NULL
        WHERE id = $2 AND mfa_enabled = false
          AND password_hash = $3
          AND is_active AND deleted_at IS NULL`,
      [encryptSecret(secret), session.user.id, reauth.passwordHash],
    );
    if (updated.rowCount === 0) {
      await client.query('ROLLBACK');
      await resolveAttempt(claim.id, 'failure', 'mfa setup: estado alterado');
      return NextResponse.json(
        { error: 'A autenticação em dois passos já está ativa.' },
        { status: 409 },
      );
    }

    await resolveAttempt(claim.id, 'consumed', 'mfa setup', client);
    await insertAudit(client, {
      tenantId: session.user.tenantId,
      actorUserId: session.user.id,
      actorRole: session.user.role,
      action: 'auth.mfa_setup',
      entity: 'user',
      entityId: session.user.id,
      ip: clientIp(request),
      userAgent: request.headers.get('user-agent'),
    });
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    console.error('[auth] falha no setup de 2FA', error);
    return NextResponse.json(
      { error: 'Não foi possível gerar o segredo de 2FA.' },
      { status: 500 },
    );
  } finally {
    client.release();
  }

  return NextResponse.json({
    secret,
    otpauth: otpauthUrl(secret, session.user.email),
  });
}
