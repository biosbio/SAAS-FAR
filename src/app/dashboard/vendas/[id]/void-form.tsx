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

type Method = (typeof METHODS)[number]['value'];

export function VoidForm({ saleId }: { saleId: string }) {
  const router = useRouter();
  const [reason, setReason] = useState('');
  const [refundMethod, setRefundMethod] = useState<Method>('cash');
  const [refundReference, setRefundReference] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function submit() {
    setError(null);
    if (refundMethod !== 'cash' && refundReference.trim() === '') {
      setError('Indique a referência do reembolso.');
      return;
    }
    setLoading(true);

    try {
      const response = await fetch(`/api/sales/${saleId}/void`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reason,
          refundMethod,
          refundReference:
            refundMethod === 'cash' ? null : refundReference.trim(),
        }),
      });

      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
      };

      if (!response.ok) {
        setError(data.error ?? 'Não foi possível anular.');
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
    <div className="mt-3 space-y-2">
      <textarea
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        rows={2}
        placeholder="Motivo (ex.: engano na leitura, cliente desistiu)"
        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
      />

      <label className="block text-xs font-medium text-slate-600">
        Reembolso ao cliente feito por
        <select
          value={refundMethod}
          onChange={(event) => setRefundMethod(event.target.value as Method)}
          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500"
        >
          {METHODS.map((method) => (
            <option key={method.value} value={method.value}>
              {method.label}
            </option>
          ))}
        </select>
      </label>

      {refundMethod !== 'cash' ? (
        <input
          value={refundReference}
          onChange={(event) => setRefundReference(event.target.value)}
          placeholder="Referência do reembolso"
          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
        />
      ) : null}

      {error ? (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      ) : null}

      <button
        type="button"
        onClick={submit}
        disabled={loading || reason.trim().length < 5}
        className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {loading ? 'A anular…' : 'Anular venda e registar reembolso'}
      </button>
    </div>
  );
}
