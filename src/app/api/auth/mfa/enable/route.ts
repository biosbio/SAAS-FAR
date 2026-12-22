import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { insertAudit } from '@/lib/audit';
import { servicePool } from '@/lib/db';
import { clientIp, crossSiteRejection, readJsonBody } from '@/lib/guard';
import {
  acceptTotpCode,
  claimMfaAttempt,
  MFA_MAX_FAILURES,
  requireEnrollmentReauth,
  resolveAttempt,
  resolveAttemptWithAudit,
} from '@/lib/mfa-guard';
import {
  getSession,
  revokeOtherSessions,
  rotateSessionToVerified,
  SESSION_COOKIE,
  sessionCookieOptions,
} from '@/lib/session';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  code: z.string().min(6).max(10),
  currentPassword: z.string().min(1).max(200).optional(),
});

export async function POST(request: NextRequest) {
  const crossSite = crossSiteRejection(request);
  if (crossSite) return crossSite;

  const body = await readJsonBody(request, 4096);
  if (!body.ok) return body.response;
  const parsed = bodySchema.safeParse(body.value);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Código inválido.' }, { status: 400 });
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

  // Enable exige SEMPRE a palavra-passe atual (sem janela de sessão
  // nova), além do código do segredo gerado no setup.
  const reauth = await requireEnrollmentReauth({
    userId: session.user.id,
    tenantId: session.user.tenantId,
    role: session.user.role,
    email: session.user.email,
    currentPassword: parsed.data.currentPassword,
    ip: clientIp(request),
    userAgent: request.headers.get('user-agent'),
  });
  if (!reauth.ok) {
    return NextResponse.json(
      { error: reauth.message, reauthRequired: true },
      { status: reauth.status },
    );
  }

  const { rows } = await servicePool().query<{
    mfa_secret_enc: string | null;
    mfa_enabled: boolean;
  }>('SELECT mfa_secret_enc, mfa_enabled FROM users WHERE id = $1', [
    session.user.id,
  ]);

  if (rows[0]?.mfa_enabled) {
    return NextResponse.json(
      { error: 'A autenticação em dois passos já está ativa.' },
      { status: 409 },
    );
  }
  const encrypted = rows[0]?.mfa_secret_enc;
  if (!encrypted) {
    return NextResponse.json(
      { error: 'Gere primeiro o segredo de 2FA.' },
      { status: 409 },
    );
  }

  // Reserva atómica no bucket (conta, IP) antes de verificar o código.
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

  // Aceitação do código + revogação das outras sessões + rotação da
  // atual + resolução da reserva + auditoria numa transação só:
  // sessão anterior ao MFA não sobrevive, a atual roda para token
  // novo verificado e nada conclui sem registo. A aceitação é
  // condicional ao segredo verificado, ao counter anti-replay e à
  // palavra-passe provada na reautenticação.
  const client = await servicePool().connect();
  let token: string | null = null;
  try {
    await client.query('BEGIN');
    const accepted = await acceptTotpCode({
      userId: session.user.id,
      encryptedSecret: encrypted,
      code: parsed.data.code,
      enable: true,
      client,
      expectedPasswordHash: reauth.passwordHash,
    });
    if (!accepted.ok) {
      await client.query('ROLLBACK');
      // Auditoria só na transição para bloqueado, com a resolução.
      await resolveAttemptWithAudit(
        claim.id,
        'failure',
        `mfa enable: ${accepted.reason}`,
        claim.attempts >= MFA_MAX_FAILURES
          ? {
              tenantId: session.user.tenantId,
              actorUserId: session.user.id,
              actorRole: session.user.role,
              action: 'auth.mfa_locked',
              entity: 'user',
              entityId: session.user.id,
              ip: clientIp(request),
              userAgent: request.headers.get('user-agent'),
            }
          : null,
      );
      return NextResponse.json({ error: 'Código inválido.' }, { status: 401 });
    }

    await revokeOtherSessions(session.user.id, session.id, client);
    token = await rotateSessionToVerified(
      session,
      clientIp(request),
      request.headers.get('user-agent'),
      {
        client,
        expectedMfaSecretEnc: accepted.encryptedSecret,
        expectedPasswordHash: reauth.passwordHash,
      },
    );
    if (!token) {
      await client.query('ROLLBACK');
      await resolveAttempt(claim.id, 'failure', 'mfa enable: sessão inválida');
      return NextResponse.json({ error: 'Sessão inválida.' }, { status: 401 });
    }

    await resolveAttempt(claim.id, 'success', null, client);
    await insertAudit(client, {
      tenantId: session.user.tenantId,
      actorUserId: session.user.id,
      actorRole: session.user.role,
      action: 'auth.mfa_enabled',
      entity: 'user',
      entityId: session.user.id,
      ip: clientIp(request),
      userAgent: request.headers.get('user-agent'),
    });
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    console.error('[auth] falha ao ativar 2FA', error);
    return NextResponse.json(
      { error: 'Não foi possível ativar o 2FA.' },
      { status: 500 },
    );
  } finally {
    client.release();
  }

  const response = NextResponse.json({
    ok: true,
    redirect: session.user.mustChangePassword ? '/mfa' : '/dashboard',
  });
  response.cookies.set(SESSION_COOKIE, token, sessionCookieOptions());
  return response;
}
