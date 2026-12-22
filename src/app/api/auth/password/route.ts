import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { insertAudit } from '@/lib/audit';
import { servicePool } from '@/lib/db';
import { clientIp, crossSiteRejection, readJsonBody } from '@/lib/guard';
import { verifyCurrentPassword } from '@/lib/mfa-guard';
import {
  hashPassword,
  passwordPolicy,
  tryAcquireBcryptSlot,
} from '@/lib/password';
import {
  getSession,
  SESSION_COOKIE,
  sessionCookieOptions,
} from '@/lib/session';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: z.string().min(12).max(200),
});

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

  // Sessão pré-MFA não troca credenciais: quem só tem a palavra-passe
  // não pode rodá-la e revogar as sessões do dono sem o 2.º fator.
  // (must-change com MFA ativo passa primeiro pelo verify; a flag
  // mfaFactorVerified distingue isso da sessão só-palavra-passe.)
  if (session.user.mfaEnabled && !session.mfaFactorVerified) {
    return NextResponse.json(
      { error: 'Verifique o segundo fator antes de continuar.' },
      { status: 403 },
    );
  }
  if (
    session.user.mfaEnforced &&
    !session.user.mfaEnabled &&
    !session.mfaFactorVerified
  ) {
    return NextResponse.json(
      { error: 'Configure o segundo fator antes de continuar.' },
      { status: 403 },
    );
  }

  const policy = passwordPolicy(parsed.data.newPassword);
  if (policy) {
    return NextResponse.json({ error: policy }, { status: 400 });
  }
  if (parsed.data.newPassword === parsed.data.currentPassword) {
    return NextResponse.json(
      { error: 'A nova palavra-passe deve ser diferente da atual.' },
      { status: 400 },
    );
  }

  // Reautenticação com reserva/teto por (conta, IP). O hash devolvido
  // é o que foi provado: a troca é condicional a ele, sem reler a BD
  // (reler deixava um reset do admin em voo ser sobrescrito por uma
  // troca estacionada que provou a senha antiga).
  const reauth = await verifyCurrentPassword({
    userId: session.user.id,
    tenantId: session.user.tenantId,
    role: session.user.role,
    email: session.user.email,
    password: parsed.data.currentPassword,
    ip: clientIp(request),
    userAgent: request.headers.get('user-agent'),
  });
  if (!reauth.ok) {
    return NextResponse.json(
      { error: reauth.message },
      { status: reauth.status },
    );
  }

  const release = tryAcquireBcryptSlot();
  if (!release) {
    return NextResponse.json(
      { error: 'Demasiados pedidos. Tente novamente já a seguir.' },
      { status: 429 },
    );
  }
  let hash: string;
  try {
    hash = await hashPassword(parsed.data.newPassword);
  } finally {
    release();
  }

  // Troca + revogação de todas as sessões + auditoria numa transação:
  // sessão antiga não sobrevive à troca e a troca não conclui sem
  // registo. Limpa must-change (troca própria, senha do admin morre).
  const client = await servicePool().connect();
  try {
    await client.query('BEGIN');
    const updated = await client.query(
      `UPDATE users
          SET password_hash = $2, password_changed_at = now(),
              must_change_password = false,
              failed_attempts = 0, locked_until = NULL
        WHERE id = $1 AND password_hash = $3 AND is_active
          AND deleted_at IS NULL`,
      [session.user.id, hash, reauth.passwordHash],
    );
    if (updated.rowCount === 0) {
      await client.query('ROLLBACK');
      return NextResponse.json(
        { error: 'A palavra-passe foi alterada entretanto. Entre novamente.' },
        { status: 409 },
      );
    }

    await client.query(
      `UPDATE sessions SET revoked_at = now()
        WHERE user_id = $1 AND revoked_at IS NULL`,
      [session.user.id],
    );

    await insertAudit(client, {
      tenantId: session.user.tenantId,
      actorUserId: session.user.id,
      actorRole: session.user.role,
      action: 'auth.password_changed',
      entity: 'user',
      entityId: session.user.id,
      ip: clientIp(request),
      userAgent: request.headers.get('user-agent'),
    });

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    console.error('[auth] falha ao trocar palavra-passe', error);
    return NextResponse.json(
      { error: 'Não foi possível trocar a palavra-passe.' },
      { status: 500 },
    );
  } finally {
    client.release();
  }

  const response = NextResponse.json({ ok: true, redirect: '/login' });
  response.cookies.set(SESSION_COOKIE, '', sessionCookieOptions(0));
  return response;
}
