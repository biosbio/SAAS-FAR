'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

const METHODS = [
  { value: 'cash', label: 'Dinheiro' },
  { value: 'orange_money', label: 'Orange Money' },
  { value: 'teletaku', label: 'Teletaku' },
  { value: 'psi_cedeao', label: 'PSI / CEDEAO' },
  { value: 'card', label: 'Cartão' },
  { value: 'bank_transfer', label: 'Transferência' },
] as const;

const XOF = new Intl.NumberFormat('pt-PT', {
  style: 'currency',
  currency: 'XOF',
  maximumFractionDigits: 0,
});

type Session = {
  id: string;
  openedAt: string;
  openedBy: string;
  terminal: string | null;
};

export function CashPanel({
  session,
  expected,
  pendingTotal,
  total,
  salesCount,
  blind,
}: {
  session: Session | null;
  expected: Record<string, string>;
  /** Digital por validar no turno (fora do total confirmado). */
  pendingTotal: string;
  total: string;
  salesCount: number;
  /** Contagem cega: esperado escondido até submeter (17). */
  blind: boolean;
}) {
  const router = useRouter();
  const [counted, setCounted] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  async function open() {
    setError(null);
    setLoading(true);
    try {
      const response = await fetch('/api/cash/open', { method: 'POST' });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
      };
      if (!response.ok) {
        setError(data.error ?? 'Não foi possível abrir a caixa.');
        return;
      }
      router.refresh();
    } catch {
      setError('Falha de ligação ao servidor.');
    } finally {
      setLoading(false);
    }
  }

  async function close() {
    setError(null);
    setResult(null);
    setLoading(true);

    const payload: Record<string, number> = {};
    for (const [key, value] of Object.entries(counted)) {
      if (value.trim() === '') continue;
      payload[key] = Number(value.replace(',', '.')) || 0;
    }

    try {
      const response = await fetch('/api/cash/close', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ counted: payload, notes: notes.trim() || null }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        totalDifference?: string;
      };
      if (!response.ok) {
        setError(data.error ?? 'Não foi possível fechar a caixa.');
        return;
      }

      setResult(
        Number(data.totalDifference ?? 0) === 0
          ? 'Caixa fechada sem diferença.'
          : `Caixa fechada com diferença de ${XOF.format(Number(data.totalDifference))}.`,
      );
      setCounted({});
      setNotes('');
      router.refresh();
    } catch {
      setError('Falha de ligação ao servidor.');
    } finally {
      setLoading(false);
    }
  }

  if (!session) {
    return (
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-sm font-semibold">Caixa fechada</h2>
        <p className="mt-1 text-sm text-slate-500">
          Abra a caixa para começar o turno.
        </p>
        {error ? (
          <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        ) : null}
        <button
          type="button"
          onClick={open}
          disabled={loading}
          className="mt-4 rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:opacity-60"
        >
          {loading ? 'A abrir…' : 'Abrir caixa'}
        </button>
      </section>
    );
  }

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">Caixa aberta</h2>
          <p className="mt-1 text-xs text-slate-500">
            {new Date(session.openedAt).toLocaleString('pt-PT')} ·{' '}
            {session.openedBy}
            {session.terminal ? ` · ${session.terminal}` : ''}
          </p>
        </div>
        {blind ? (
          <div className="text-right">
            <p className="text-xs font-medium text-slate-600">
              Contagem cega
            </p>
            <p className="text-xs text-slate-400">
              Conte sem ver o esperado; a diferença aparece depois do fecho.
            </p>
          </div>
        ) : (
          <div className="text-right">
            <p className="text-xs text-slate-500">Vendido no turno</p>
            <p className="text-lg font-semibold tabular-nums">
              {XOF.format(Number(total))}
            </p>
            <p className="text-xs text-slate-400">{salesCount} venda(s)</p>
            {Number(pendingTotal) > 0 ? (
              <p className="text-xs font-medium text-amber-700">
                + {XOF.format(Number(pendingTotal))} digital por validar
              </p>
            ) : null}
          </div>
        )}
      </div>

      <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {METHODS.map((method) => {
          const expectedValue = Number(expected[method.value] ?? 0);

          return (
            <label
              key={method.value}
              className="rounded-lg border border-slate-200 px-3 py-2 text-sm"
            >
              <span className="flex items-center justify-between text-xs text-slate-500">
                {method.label}
                {blind ? null : (
                  <span className="tabular-nums">
                    {XOF.format(expectedValue)}
                  </span>
                )}
              </span>
              <input
                inputMode="decimal"
                value={counted[method.value] ?? ''}
                onChange={(event) =>
                  setCounted((current) => ({
                    ...current,
                    [method.value]: event.target.value,
                  }))
                }
                placeholder="contado"
                className="mt-1 w-full border-0 border-b border-slate-200 bg-transparent px-0 py-1 text-sm tabular-nums outline-none focus:border-brand-500"
              />
            </label>
          );
        })}
      </div>

      <textarea
        value={notes}
        onChange={(event) => setNotes(event.target.value)}
        rows={2}
        placeholder="Observações do turno (obrigatório se houver diferença)"
        className="mt-3 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
      />

      {error ? (
        <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      ) : null}

      {result ? (
        <p className="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {result}
        </p>
      ) : null}

      <button
        type="button"
        onClick={close}
        disabled={loading}
        className="mt-4 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white transition hover:bg-slate-700 disabled:opacity-60"
      >
        {loading ? 'A fechar…' : 'Fechar caixa'}
      </button>
    </section>
  );
}
