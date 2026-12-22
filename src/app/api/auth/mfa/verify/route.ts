import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { insertAudit } from '@/lib/audit';
import { servicePool } from '@/lib/db';
import { clientIp, crossSiteRejection, readJsonBody } from '@/lib/guard';
import {
  acceptTotpCode,
  claimMfaAttempt,
  MFA_MAX_FAILURES,
  resolveAttempt,
  resolveAttemptWithAudit,
} from '@/lib/mfa-guard';
import {
  getSession,
  rotateSessionToVerified,
  SESSION_COOKIE,
  sessionCookieOptions,
} from '@/lib/session';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  code: z.string().min(6).max(10),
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
  if (!session.user.mfaEnabled) {
    return NextResponse.json(
      { error: 'A autenticação em dois passos ainda não está configurada.' },
      { status: 409 },
    );
  }
  if (session.mfaFactorVerified) {
    // Já verificado: não é oráculo de códigos nem consome counter.
    return NextResponse.json(
      { error: 'O segundo fator já foi verificado nesta sessão.' },
      { status: 409 },
    );
  }

  const { rows } = await servicePool().query<{ mfa_secret_enc: string | null }>(
    'SELECT mfa_secret_enc FROM users WHERE id = $1',
    [session.user.id],
  );
  const encrypted = rows[0]?.mfa_secret_enc;
  if (!encrypted) {
    return NextResponse.json(
      { error: 'Configuração de 2FA em falta.' },
      { status: 409 },
    );
  }

  // Reserva atómica no bucket (conta, IP) antes de verificar: rajada
  // paralela só passa MFA_MAX_FAILURES códigos pelo oráculo e o
  // bloqueio é deste IP, não da conta em todo o lado.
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

  // Aceitação (counter anti-replay) + rotação do token + resolução da
  // reserva + auditoria numa transação: cópias pré-MFA do cookie
  // morrem e a subida de privilégio não conclui sem registo. Um reset
  // MFA em voo muda o segredo/estado e a rotação recusa.
  const client = await servicePool().connect();
  let token: string | null = null;
  try {
    await client.query('BEGIN');
    const accepted = await acceptTotpCode({
      userId: session.user.id,
      encryptedSecret: encrypted,
      code: parsed.data.code,
      client,
    });
    if (!accepted.ok) {
      await client.query('ROLLBACK');
      await resolveAttemptWithAudit(
        claim.id,
        'failure',
        `mfa verify: ${accepted.reason}`,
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

    token = await rotateSessionToVerified(
      session,
      clientIp(request),
      request.headers.get('user-agent'),
      { client, expectedMfaSecretEnc: accepted.encryptedSecret },
    );
    if (!token) {
      await client.query('ROLLBACK');
      await resolveAttempt(claim.id, 'failure', 'mfa verify: sessão inválida');
      return NextResponse.json({ error: 'Sessão inválida.' }, { status: 401 });
    }

    await resolveAttempt(claim.id, 'success', null, client);
    await insertAudit(client, {
      tenantId: session.user.tenantId,
      actorUserId: session.user.id,
      actorRole: session.user.role,
      action: 'auth.mfa_verified',
      entity: 'user',
      entityId: session.user.id,
      ip: clientIp(request),
      userAgent: request.headers.get('user-agent'),
    });
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    console.error('[auth] falha ao verificar 2FA', error);
    return NextResponse.json(
      { error: 'Não foi possível verificar o 2FA.' },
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
