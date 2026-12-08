import { redirect } from 'next/navigation';
import { getSession } from '@/lib/session';
import { LoginForm } from './login-form';

export const dynamic = 'force-dynamic';

export default async function LoginPage() {
  const session = await getSession();

  if (session) {
    redirect(session.mfaVerified ? '/dashboard' : '/mfa');
  }

  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-8 text-center">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-600 text-xl font-bold text-white shadow-sm">
            SF
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">SAAS-FAR</h1>
          <p className="mt-1 text-sm text-slate-500">
            Gestão de farmácias · Guiné-Bissau
          </p>
        </div>

        <LoginForm />

        <p className="mt-6 text-center text-xs text-slate-400">
          Demonstração: <span className="font-medium">admin@demo.gw</span> ·{' '}
          <span className="font-medium">Demo!Admin2026</span>
        </p>
      </div>
    </main>
  );
}
