'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';

const inputClass =
  'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100';

export function PasswordForm() {
  const router = useRouter();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setNotice(null);

    if (newPassword !== repeat) {
      setError('A confirmação não coincide com a nova palavra-passe.');
      return;
    }

    setLoading(true);

    try {
      const response = await fetch('/api/auth/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        redirect?: string;
      };

      if (!response.ok) {
        setError(data.error ?? 'Não foi possível alterar a palavra-passe.');
        return;
      }

      setNotice('Palavra-passe alterada. A entrar de novo…');
      router.replace(data.redirect ?? '/login');
      router.refresh();
    } catch {
      setError('Falha de ligação ao servidor.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <form
      onSubmit={submit}
      className="grid gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:grid-cols-2"
    >
      <h2 className="text-sm font-semibold sm:col-span-2">
        Alterar palavra-passe
      </h2>

      <div className="sm:col-span-2">
        <label htmlFor="current" className="mb-1 block text-sm font-medium text-slate-700">
          Palavra-passe atual
        </label>
        <input
          id="current"
          type="password"
          required
          value={currentPassword}
          onChange={(event) => setCurrentPassword(event.target.value)}
          className={inputClass}
        />
      </div>

      <div>
        <label htmlFor="new" className="mb-1 block text-sm font-medium text-slate-700">
          Nova palavra-passe
        </label>
        <input
          id="new"
          type="password"
          required
          minLength={12}
          value={newPassword}
          onChange={(event) => setNewPassword(event.target.value)}
          className={inputClass}
        />
      </div>

      <div>
        <label htmlFor="repeat" className="mb-1 block text-sm font-medium text-slate-700">
          Repetir nova palavra-passe
        </label>
        <input
          id="repeat"
          type="password"
          required
          minLength={12}
          value={repeat}
          onChange={(event) => setRepeat(event.target.value)}
          className={inputClass}
        />
      </div>

      {error ? (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 sm:col-span-2">
          {error}
        </p>
      ) : null}

      {notice ? (
        <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800 sm:col-span-2">
          {notice}
        </p>
      ) : null}

      <div className="sm:col-span-2">
        <button
          type="submit"
          disabled={loading}
          className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:opacity-60"
        >
          {loading ? 'A guardar…' : 'Alterar palavra-passe'}
        </button>
      </div>
    </form>
  );
}
