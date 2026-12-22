'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

export type SupportRequestItem = {
  id: string;
  operatorName: string;
  operatorEmail: string;
  reason: string;
  status: string;
  requestedMinutes: number;
  grantedAt: string;
  expiresAt: string;
};

const STATUS_LABEL: Record<string, string> = {
  pending: 'Pendente da sua decisão',
  approved: 'Aprovado',
  rejected: 'Rejeitado',
  revoked: 'Revogado/caducado',
};

/**
 * Pedidos de acesso do suporte interno a esta farmácia. Sem a sua
 * aprovação, o suporte não tem acesso nenhum; a janela aprovada é
 * temporária e pode ser revogada aqui a qualquer momento.
 */
export function SupportRequests({
  requests,
}: {
  requests: SupportRequestItem[];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function decide(id: string, decision: string) {
    setBusy(id);
    setError(null);
    try {
      const response = await fetch(`/api/support/access/${id}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
      };
      if (!response.ok) {
        setError(data.error ?? 'Não foi possível registar a decisão.');
        return;
      }
      router.refresh();
    } catch {
      setError('Falha de ligação ao servidor.');
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
      <header className="border-b border-slate-100 px-4 py-3">
        <h2 className="text-sm font-semibold">
          Pedidos de acesso do suporte
        </h2>
        <p className="mt-0.5 text-xs text-slate-500">
          O suporte interno só acede com a sua aprovação, pelo tempo pedido.
          Tudo fica registado na auditoria com o nome do operador.
        </p>
      </header>
      {requests.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-slate-400">
          Sem pedidos de suporte.
        </p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {requests.map((request) => (
            <li key={request.id} className="px-4 py-3 text-sm">
              <p className="font-medium">
                {request.operatorName}{' '}
                <span className="text-xs font-normal text-slate-400">
                  ({request.operatorEmail})
                </span>
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                {STATUS_LABEL[request.status] ?? request.status} ·{' '}
                {request.requestedMinutes} min ·{' '}
                {new Date(request.grantedAt).toLocaleString('pt-PT')}
                {request.status === 'approved'
                  ? ` · até ${new Date(request.expiresAt).toLocaleString('pt-PT')}`
                  : ''}
              </p>
              <p className="mt-1 text-slate-600">{request.reason}</p>
              {request.status === 'pending' ? (
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    disabled={busy === request.id}
                    onClick={() => decide(request.id, 'approved')}
                    className="rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-brand-700 disabled:opacity-60"
                  >
                    Aprovar {request.requestedMinutes} min
                  </button>
                  <button
                    type="button"
                    disabled={busy === request.id}
                    onClick={() => decide(request.id, 'rejected')}
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-60"
                  >
                    Rejeitar
                  </button>
                </div>
              ) : null}
              {request.status === 'approved' ? (
                <div className="mt-2">
                  <button
                    type="button"
                    disabled={busy === request.id}
                    onClick={() => decide(request.id, 'revoked')}
                    className="rounded-lg border border-red-200 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-60"
                  >
                    Revogar acesso
                  </button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {error ? (
        <p className="mx-4 mb-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      ) : null}
    </section>
  );
}
