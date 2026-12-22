import { redirect } from 'next/navigation';
import { roleLabel } from '@/lib/rbac';
import { getSession } from '@/lib/session';
import { PasswordForm } from './password-form';

export const dynamic = 'force-dynamic';

export default async function ProfilePage() {
  const session = await getSession();

  if (!session) redirect('/login');

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Perfil</h1>
        <p className="mt-1 text-sm text-slate-500">
          Os seus dados de acesso e a sua palavra-passe.
        </p>
      </div>

      <section className="grid gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:grid-cols-2">
        <div>
          <p className="text-xs uppercase tracking-wide text-slate-400">Nome</p>
          <p className="text-sm font-medium">{session.user.fullName}</p>
        </div>
        <div>
          <p className="text-xs uppercase tracking-wide text-slate-400">
            E-mail
          </p>
          <p className="text-sm font-medium">{session.user.email}</p>
        </div>
        <div>
          <p className="text-xs uppercase tracking-wide text-slate-400">Papel</p>
          <p className="text-sm font-medium">{roleLabel(session.user.role)}</p>
        </div>
        <div>
          <p className="text-xs uppercase tracking-wide text-slate-400">
            Farmácia
          </p>
          <p className="text-sm font-medium">
            {session.user.tenantName ?? 'Suporte da plataforma'}
          </p>
        </div>
      </section>

      {session.user.mustChangePassword ? (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
          A sua palavra-passe foi definida pelo administrador e tem de ser
          trocada antes de usar o resto do sistema.
        </p>
      ) : null}

      <PasswordForm />
    </div>
  );
}
