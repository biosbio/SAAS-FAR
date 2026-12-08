import { redirect } from 'next/navigation';
import { getSession } from '@/lib/session';
import { MfaForm } from './mfa-form';

export const dynamic = 'force-dynamic';

export default async function MfaPage() {
  const session = await getSession();

  if (!session) redirect('/login');
  if (session.mfaVerified) redirect('/dashboard');

  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-8 text-center">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-600 text-xl font-bold text-white shadow-sm">
            SF
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">
            Verificação em dois passos
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            {session.user.email}
          </p>
        </div>

        <MfaForm
          setupRequired={!session.user.mfaEnabled}
          email={session.user.email}
        />
      </div>
    </main>
  );
}
