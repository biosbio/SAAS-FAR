'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import {
  bumpGeneration,
  clearOfflineSession,
  readIdentity,
} from '@/lib/offline-search';

export function LoginForm() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [tenantSlug, setTenantSlug] = useState('');
  const [showTenant, setShowTenant] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          password,
          tenantSlug: tenantSlug.trim() || undefined,
        }),
      });

      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        redirect?: string;
      };

      if (!response.ok) {
        setError(data.error ?? 'Não foi possível iniciar sessão.');
        return;
      }

      // Troca de conta neste dispositivo: as cópias offline (catálogo e
      // clientes) da conta anterior são apagadas já, e qualquer
      // sincronização em voo da sessão anterior é invalidada. A fila de
      // vendas fica ligada a quem a criou, invisível para esta conta.
      const previous = readIdentity();
      const slug = tenantSlug.trim().toLowerCase();
      const sameAccount =
        previous !== null &&
        (previous.email ?? '').toLowerCase() === email.trim().toLowerCase() &&
        (slug === '' || (previous.tenantSlug ?? '').toLowerCase() === slug);
      if (previous && !sameAccount) {
        clearOfflineSession();
      } else {
        bumpGeneration();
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
      <div>
        <label
          htmlFor="email"
          className="mb-1 block text-sm font-medium text-slate-700"
        >
          E-mail
        </label>
        <input
          id="email"
          type="email"
          autoComplete="username"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
        />
      </div>

      <div>
        <label
          htmlFor="password"
          className="mb-1 block text-sm font-medium text-slate-700"
        >
          Palavra-passe
        </label>
        <input
          id="password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
        />
      </div>

      {showTenant ? (
        <div>
          <label
            htmlFor="tenant"
            className="mb-1 block text-sm font-medium text-slate-700"
          >
            Identificador da farmácia
          </label>
          <input
            id="tenant"
            type="text"
            value={tenantSlug}
            onChange={(event) => setTenantSlug(event.target.value)}
            placeholder="ex.: farmacia-demo"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
          />
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setShowTenant(true)}
          className="text-xs font-medium text-brand-700 hover:underline"
        >
          Trabalho em mais de uma farmácia?
        </button>
      )}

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
        disabled={loading}
        className="w-full rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {loading ? 'A entrar…' : 'Entrar'}
      </button>
    </form>
  );
}
