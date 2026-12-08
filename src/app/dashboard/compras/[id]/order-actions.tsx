'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

export function OrderActions({ orderId }: { orderId: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<'receive' | 'cancel' | null>(null);

  async function call(action: 'receive' | 'cancel') {
    setError(null);
    setLoading(action);

    try {
      const response = await fetch(`/api/purchases/${orderId}/${action}`, {
        method: 'POST',
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
      };

      if (!response.ok) {
        setError(data.error ?? 'Não foi possível concluir a operação.');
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
      <h2 className="text-sm font-semibold">Receção</h2>
      <p className="mt-1 text-xs text-slate-500">
        Ao receber, cada linha entra no stock como lote (usa o lote e a validade
        indicados na encomenda). A operação fica na auditoria.
      </p>

      {error ? (
        <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      ) : null}

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => call('receive')}
          disabled={loading !== null}
          className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:opacity-60"
        >
          {loading === 'receive' ? 'A receber…' : 'Receber e dar entrada no stock'}
        </button>
        <button
          type="button"
          onClick={() => call('cancel')}
          disabled={loading !== null}
          className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-600 transition hover:bg-slate-100 disabled:opacity-60"
        >
          {loading === 'cancel' ? 'A anular…' : 'Anular encomenda'}
        </button>
      </div>
    </section>
  );
}
