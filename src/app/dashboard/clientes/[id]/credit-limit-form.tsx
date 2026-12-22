'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';

export function CreditLimitForm({
  customerId,
  currentLimit,
}: {
  customerId: string;
  currentLimit: string;
}) {
  const router = useRouter();
  const [limit, setLimit] = useState(String(Math.round(Number(currentLimit))));
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const response = await fetch(`/api/customers/${customerId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          creditLimit: Number(limit.replace(',', '.')) || 0,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
      };
      if (!response.ok) {
        setError(data.error ?? 'Não foi possível guardar o limite.');
        return;
      }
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
      className="flex flex-wrap items-end gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
    >
      <label className="text-xs font-medium text-slate-600">
        Limite de fiado autorizado (XOF)
        <input
          inputMode="decimal"
          value={limit}
          onChange={(event) => setLimit(event.target.value)}
          className="mt-1 block w-40 rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
        />
      </label>
      <button
        type="submit"
        disabled={loading}
        className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white transition hover:bg-slate-700 disabled:opacity-60"
      >
        {loading ? 'A guardar…' : 'Guardar limite'}
      </button>
      <p className="w-full text-xs text-slate-400">
        0 = sem fiado. Só gerente ou administrador pode alterar.
      </p>
      {error ? (
        <p role="alert" className="w-full rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      ) : null}
    </form>
  );
}
