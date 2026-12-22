import { redirect } from 'next/navigation';
import {
  getCashState,
  listCashSessions,
  listPendingDigitalPayments,
} from '@/lib/cash';
import { formatDateTime, formatXof } from '@/lib/format';
import { can } from '@/lib/rbac';
import { getSession } from '@/lib/session';
import { CashPanel } from './cash-panel';
import { ValidatePaymentButton } from './validate-payment-button';

export const dynamic = 'force-dynamic';

export default async function CashPage() {
  const session = await getSession();

  if (!session) redirect('/login');
  if (!session.user.tenantId) redirect('/login');
  if (!can(session.user.role, 'cash.close')) redirect('/dashboard');

  const [state, history, pendingPayments] = await Promise.all([
    getCashState(session.user.tenantId, session.user.id, session.user.role),
    listCashSessions(session.user.tenantId, session.user.id, 10),
    listPendingDigitalPayments(
      session.user.tenantId,
      session.user.id,
      session.user.role,
    ),
  ]);

  const totalDifference = history.reduce(
    (sum, row) =>
      sum +
      Object.values(row.difference ?? {}).reduce(
        (inner, value) => inner + Number(value),
        0,
      ),
    0,
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Caixa</h1>
        <p className="mt-1 text-sm text-slate-500">
          Abertura, conferência e fecho do turno.
        </p>
      </div>

      <CashPanel
        session={
          state.session
            ? {
                id: state.session.id,
                openedAt: state.session.opened_at,
                openedBy: state.session.opened_by,
                terminal: state.session.terminal,
              }
            : null
        }
        expected={state.expected}
        pendingTotal={state.pendingTotal}
        total={state.total}
        salesCount={state.salesCount}
        blind={state.blind}
      />

      <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
        <header className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
          <h2 className="text-sm font-semibold">Histórico</h2>
          <span className="text-xs text-slate-400">
            diferença acumulada: {formatXof(totalDifference)}
          </span>
        </header>

        {history.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-slate-400">
            Ainda não há fechos de caixa.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {history.map((row) => {
              const diff = Object.values(row.difference ?? {}).reduce(
                (sum, value) => sum + Number(value),
                0,
              );

              return (
                <li
                  key={row.id}
                  className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm"
                >
                  <div>
                    <p className="font-medium">
                      {formatDateTime(row.opened_at)}
                      {row.closed_at ? ` → ${formatDateTime(row.closed_at)}` : ''}
                    </p>
                    <p className="text-xs text-slate-400">
                      {row.opened_by ?? '—'}
                      {row.closed_by ? ` · fechada por ${row.closed_by}` : ''}
                    </p>
                  </div>
                  <div className="text-right">
                    <p
                      className={
                        row.status === 'open'
                          ? 'text-xs font-medium text-emerald-700'
                          : diff === 0
                            ? 'text-xs font-medium text-slate-500'
                            : 'text-xs font-medium text-red-700'
                      }
                    >
                      {row.status === 'open'
                        ? 'aberta'
                        : `diferença ${formatXof(diff)}`}
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
