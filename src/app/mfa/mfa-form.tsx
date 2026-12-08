'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';

type Setup = { secret: string; otpauth: string };

export function MfaForm({
  setupRequired,
  email,
}: {
  setupRequired: boolean;
  email: string;
}) {
  const router = useRouter();
  const [code, setCode] = useState('');
  const [setup, setSetup] = useState<Setup | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!setupRequired) return;

    let cancelled = false;

    async function start() {
      const response = await fetch('/api/auth/mfa/setup', { method: 'POST' });
      const data = (await response.json().catch(() => ({}))) as
        | Setup
        | { error?: string };

      if (cancelled) return;

      if (!response.ok || !('secret' in data)) {
        setError(
          ('error' in data && data.error) ||
            'Não foi possível gerar o segredo de 2FA.',
        );
        return;
      }

      setSetup(data);
    }

    void start();

    return () => {
      cancelled = true;
    };
  }, [setupRequired]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const response = await fetch(
        setupRequired ? '/api/auth/mfa/enable' : '/api/auth/mfa/verify',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code }),
        },
      );

      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        redirect?: string;
      };

      if (!response.ok) {
        setError(data.error ?? 'Código inválido.');
        return;
      }

      router.replace(data.redirect ?? '/dashboard');
      router.refresh();
    } catch {
      setError('Falha de ligação ao servidor.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"
    >
      {setupRequired ? (
        <div className="space-y-3">
          <p className="text-sm text-slate-600">
            A sua conta exige 2FA. Abra a aplicação autenticadora (Google
            Authenticator, Authy ou 1Password) e adicione a conta{' '}
            <span className="font-medium text-slate-900">{email}</span>.
          </p>

          {setup ? (
            <div className="space-y-2 rounded-lg bg-slate-50 p-3">
              <p className="text-xs font-medium text-slate-500">
                Chave manual (base32)
              </p>
              <code className="block break-all rounded bg-white px-2 py-1.5 font-mono text-xs text-slate-800">
                {setup.secret}
              </code>
              <p className="text-xs font-medium text-slate-500">
                Ou abra este endereço no telemóvel
              </p>
              <code className="block break-all rounded bg-white px-2 py-1.5 font-mono text-[10px] text-slate-600">
                {setup.otpauth}
              </code>
            </div>
          ) : (
            <p className="text-xs text-slate-400">A gerar segredo…</p>
          )}
        </div>
      ) : (
        <p className="text-sm text-slate-600">
          Introduza o código de 6 dígitos da sua aplicação autenticadora.
        </p>
      )}

      <div>
        <label
          htmlFor="code"
          className="mb-1 block text-sm font-medium text-slate-700"
        >
          Código de verificação
        </label>
        <input
          id="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]*"
          maxLength={6}
          required
          value={code}
          onChange={(event) =>
            setCode(event.target.value.replace(/\D/g, '').slice(0, 6))
          }
          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-center font-mono text-lg tracking-[0.4em] outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
        />
      </div>

      {error ? (
        <p
          role="alert"
          className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700"
        >
          {error}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={loading || code.length !== 6 || (setupRequired && !setup)}
        className="w-full rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {loading ? 'A verificar…' : 'Verificar'}
      </button>

      <button
        type="button"
        onClick={async () => {
          await fetch('/api/auth/logout', { method: 'POST' });
          router.replace('/login');
          router.refresh();
        }}
        className="w-full text-xs font-medium text-slate-500 hover:text-slate-800"
      >
        Sair
      </button>
    </form>
  );
}
