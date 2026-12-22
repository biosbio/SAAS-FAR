'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

/**
 * Valida ou rejeita um pagamento digital «por validar» (outro
 * utilizador). Rejeitar exige motivo: dívida mantém-se; venda com
 * cliente vira fiado; sem cliente fica valor por cobrar/perda.
 */
export function ValidatePaymentButton({
  kind,
  ownerId,
  paymentId,
}: {
  kind: 'sale' | 'customer';
  ownerId: string;
  paymentId: string;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<'validate' | 'reject' | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');

  const base =
    kind === 'sale'
      ? `/api/sales/${ownerId}/payments/${paymentId}`
      : `/api/customers/${ownerId}/payments/${paymentId}`;

  async function act(action: 'validate' | 'reject') {
    if (action === 'reject' && reason.trim().length < 5) {
      setError('Indique o motivo da rejeição (mínimo 5 caracteres).');
      return;
    }
    setError(null);
    setLoading(action);
    try {
      const response = await fetch(`${base}/${action}`, {
        method: 'POST',
        ...(action === 'reject'
          ? {
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ reason: reason.trim() }),
            }
          : {}),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
      };
      if (!response.ok) {
        setError(
          data.error ??
            (action === 'validate'
              ? 'Não foi possível validar.'
              : 'Não foi possível rejeitar.'),
        );
        return;
      }
      router.refresh();
    } catch {
      setError('Falha de ligação ao servidor.');
    } finally {
      setLoading(null);
    }
  }

  if (rejecting) {
    return (
      <span className="inline-flex flex-wrap items-center gap-2">
        <input
          type="text"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          placeholder="Motivo da rejeição (obrigatório)"
          maxLength={500}
          className="w-56 rounded-lg border border-slate-300 px-2.5 py-1 text-xs text-slate-900 placeholder:text-slate-400 focus:border-red-500 focus:outline-none"
        />
        <button
          type="button"
          onClick={() => act('reject')}
          disabled={loading !== null}
          className="rounded-lg bg-red-600 px-2.5 py-1 text-xs font-semibold text-white transition hover:bg-red-700 disabled:opacity-60"
        >
          {loading === 'reject' ? 'A rejeitar…' : 'Confirmar rejeição'}
        </button>
        <button
          type="button"
          onClick={() => {
            setRejecting(false);
            setError(null);
          }}
          disabled={loading !== null}
          className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:bg-slate-100 disabled:opacity-60"
        >
          Voltar
        </button>
        {error ? <span className="text-xs text-red-700">{error}</span> : null}
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        onClick={() => act('validate')}
        disabled={loading !== null}
        className="rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white transition hover:bg-emerald-700 disabled:opacity-60"
      >
        {loading === 'validate' ? 'A validar…' : 'Validar'}
      </button>
      <button
        type="button"
        onClick={() => setRejecting(true)}
        disabled={loading !== null}
        className="rounded-lg border border-red-300 px-2.5 py-1 text-xs font-semibold text-red-700 transition hover:bg-red-50 disabled:opacity-60"
      >
        Rejeitar
      </button>
      {error ? <span className="text-xs text-red-700">{error}</span> : null}
    </span>
  );
}
