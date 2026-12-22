'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

export type ReceiveItem = {
  id: string;
  productName: string;
  ordered: number;
  alreadyReceived: number;
};

export function OrderActions({
  orderId,
  items,
}: {
  orderId: string;
  items: ReceiveItem[];
}) {
  const router = useRouter();
  const [counted, setCounted] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [finalReceipt, setFinalReceipt] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<'receive' | 'cancel' | null>(null);

  async function receive() {
    setError(null);
    const lines: Array<{ itemId: string; receivedQuantity: number }> = [];
    for (const item of items) {
      const raw = (counted[item.id] ?? '').trim();
      if (raw === '') {
        setError(
          `Conte a linha "${item.productName}" (zero se não veio).`,
        );
        return;
      }
      const quantity = Number(raw.replace(',', '.'));
      if (!Number.isFinite(quantity) || quantity < 0) {
        setError(`Quantidade contada inválida em "${item.productName}".`);
        return;
      }
      lines.push({ itemId: item.id, receivedQuantity: quantity });
    }

    setLoading('receive');
    try {
      const response = await fetch(`/api/purchases/${orderId}/receive`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lines,
          discrepancyReason: reason.trim() || null,
          finalReceipt,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
      };
      if (!response.ok) {
        setError(data.error ?? 'Não foi possível receber a encomenda.');
        return;
      }
      router.refresh();
    } catch {
      setError('Falha de ligação ao servidor.');
    } finally {
      setLoading(null);
    }
  }

  async function cancel() {
    setError(null);
    setLoading('cancel');
    try {
      const response = await fetch(`/api/purchases/${orderId}/cancel`, {
        method: 'POST',
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
      };
      if (!response.ok) {
        setError(data.error ?? 'Não foi possível anular a encomenda.');
        return;
      }
      router.refresh();
    } catch {
      setError('Falha de ligação ao servidor.');
    } finally {
      setLoading(null);
    }
  }

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <h2 className="text-sm font-semibold">Receção — conte o que chegou</h2>
      <p className="mt-1 text-xs text-slate-500">
        Entra no stock só a quantidade contada de cada linha, não a
        encomendada. Se faltar ou sobrar, indique o motivo; a encomenda fica
        parcial para receber o resto depois.
      </p>

      <div className="mt-3 space-y-2">
        {items.map((item) => (
          <label
            key={item.id}
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2 text-sm"
          >
            <span>
              {item.productName}
              <span className="block text-xs text-slate-400">
                encomendado {item.ordered}
                {item.alreadyReceived > 0
                  ? ` · já recebido ${item.alreadyReceived}`
                  : ''}
              </span>
            </span>
            <input
              inputMode="decimal"
              value={counted[item.id] ?? ''}
              onChange={(event) =>
                setCounted((current) => ({
                  ...current,
                  [item.id]: event.target.value,
                }))
              }
              placeholder="contado"
              className="w-28 rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums outline-none focus:border-brand-500"
            />
          </label>
        ))}
      </div>

      <textarea
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        rows={2}
        placeholder="Motivo da divergência (obrigatório se faltar ou sobrar)"
        className="mt-3 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
      />

      <label className="mt-2 flex items-center gap-2 text-sm text-slate-700">
        <input
          type="checkbox"
          checked={finalReceipt}
          onChange={(event) => setFinalReceipt(event.target.checked)}
          className="h-4 w-4 rounded border-slate-300"
        />
        Fechar a encomenda mesmo com falta (gerente/administrador)
      </label>

      {error ? (
        <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      ) : null}

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={receive}
          disabled={loading !== null}
          className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:opacity-60"
        >
          {loading === 'receive'
            ? 'A receber…'
            : 'Registar contagem e dar entrada no stock'}
        </button>
        <button
          type="button"
          onClick={cancel}
          disabled={loading !== null}
          className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-600 transition hover:bg-slate-100 disabled:opacity-60"
        >
          {loading === 'cancel' ? 'A anular…' : 'Anular encomenda'}
        </button>
      </div>
    </section>
  );
}
