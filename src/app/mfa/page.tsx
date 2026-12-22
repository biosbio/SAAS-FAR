import { redirect } from 'next/navigation';
import { PasswordForm } from '@/app/dashboard/perfil/password-form';
import { getSession } from '@/lib/session';
import { MfaForm } from './mfa-form';

export const dynamic = 'force-dynamic';

export default async function MfaPage() {
  const session = await getSession();

  if (!session) redirect('/login');
  if (session.mfaVerified) redirect('/dashboard');

  const mustChange = session.user.mustChangePassword;
  // Troca forçada só depois do fator (ativo verificado ou configurado):
  // sem MFA exigido, vai direta; com MFA pendente, o formulário MFA vem
  // primeiro e o verify/enable devolve para aqui.
  const showPasswordForm =
    mustChange &&
    (session.mfaFactorVerified ||
      (!session.user.mfaEnabled && !session.user.mfaEnforced));

  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-8 text-center">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-600 text-xl font-bold text-white shadow-sm">
            SF
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">
            {showPasswordForm
              ? 'Troque a palavra-passe inicial'
              : 'Verificação em dois passos'}
          </h1>
          <p className="mt-1 text-sm text-slate-500">{session.user.email}</p>
          {showPasswordForm ? (
            <p className="mt-2 text-sm text-slate-500">
              A palavra-passe foi definida pelo administrador. Escolha a sua
              antes de continuar.
            </p>
          ) : null}
        </div>

        {showPasswordForm ? (
          <PasswordForm />
        ) : (
          <MfaForm
            setupRequired={!session.user.mfaEnabled}
            email={session.user.email}
          />
        )}
      </div>
    </main>
  );
}
