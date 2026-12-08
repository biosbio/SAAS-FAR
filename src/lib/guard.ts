import { NextResponse } from 'next/server';
import { can, requiresMfa, type Action } from './rbac';
import { getSession, type Session } from './session';

export type Guarded = {
  session: Session & { user: Session['user'] & { tenantId: string } };
};

export type GuardFailure = { response: NextResponse };

/**
 * Verifica sessão, tenant, 2FA e permissão antes de executar uma ação.
 * Devolve a sessão já estreitada (tenantId garantido) ou uma resposta de erro.
 */
export async function guard(
  action?: Action,
): Promise<Guarded | GuardFailure> {
  const session = await getSession();

  if (!session) {
    return {
      response: NextResponse.json(
        { error: 'Sessão inválida.' },
        { status: 401 },
      ),
    };
  }

  if (!session.mfaVerified) {
    return {
      response: NextResponse.json(
        { error: 'Verifique o segundo fator antes de continuar.' },
        { status: 403 },
      ),
    };
  }

  if (!session.user.tenantId) {
    return {
      response: NextResponse.json(
        { error: 'Esta operação exige uma conta de farmácia.' },
        { status: 403 },
      ),
    };
  }

  if (action) {
    if (!can(session.user.role, action)) {
      return {
        response: NextResponse.json(
          { error: 'Não tem permissão para esta operação.' },
          { status: 403 },
        ),
      };
    }

    if (requiresMfa(action) && !session.mfaVerified) {
      return {
        response: NextResponse.json(
          { error: 'Esta operação exige 2FA.' },
          { status: 403 },
        ),
      };
    }
  }

  return {
    session: session as Guarded['session'],
  };
}

export function isFailure(value: Guarded | GuardFailure): value is GuardFailure {
  return 'response' in value;
}
