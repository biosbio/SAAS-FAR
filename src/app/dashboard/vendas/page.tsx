import Link from 'next/link';
import { redirect } from 'next/navigation';
import { formatDateTime, formatXof } from '@/lib/format';
import { can } from '@/lib/rbac';
import { listSales } from '@/lib/sales';
import { getSession } from '@/lib/session';

export const dynamic = 'force-dynamic';

const STATUS_LABEL: Record<string, string> = {
  completed: 'Concluída',
  voided: 'Anulada',
  pending_payment: 'Pagamento pendente',
  draft: 'Rascunho',
};

export default async function SalesPage() {
  const session = await getSession();

  if (!session) redirect('/login');
  if (!session.user.tenantId) redirect('/login');

  const data = await listSales(session.user.tenantId, session.user.id, {
    limit: 50,
    role: session.user.role,
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Vendas</h1>
          <p className="mt-1 text-sm text-slate-500">
            {data.total} venda(s) registada(s).
          </p>
        </div>

        {can(session.user.role, 'sales.create') ? (
          <Link
            href="/dashboard/vendas/nova"
            className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-700"
          >
            Nova venda
          </Link>
        ) : null}
      </div>

      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        {data.items.length === 0 ? (
          <p className="px-4 py-10 text-center text-sm text-slate-400">
            Ainda não há vendas.
          </p>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">Documento</th>
                <th className="px-4 py-2.5 font-medium">Data</th>
                <th className="hidden px-4 py-2.5 font-medium sm:table-cell">
                  Operador
                </th>
                <th className="px-4 py-2.5 text-right font-medium">Artigos</th>
                <th className="px-4 py-2.5 text-right font-medium">Total</th>
                <th className="px-4 py-2.5 font-medium">Estado</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.items.map((sale) => (
                <tr key={sale.id} className="hover:bg-slate-50">
                  <td className="px-4 py-2.5">
                    <Link
                      href={`/dashboard/vendas/${sale.id}`}
                      className="font-medium text-brand-700 hover:underline"
                    >
                      {sale.series}/{sale.number}
                    </Link>
                  </td>
                  <td className="px-4 py-2.5 text-slate-600">
                    {formatDateTime(sale.created_at)}
                  </td>
                  <td className="hidden px-4 py-2.5 text-slate-600 sm:table-cell">
                    {sale.cashier ?? '—'}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums text-slate-600">
                    {sale.item_count}
                  </td>
                  <td className="px-4 py-2.5 text-right font-semibold tabular-nums">
                    {formatXof(sale.total)}
                  </td>
                  <td className="px-4 py-2.5">
                    <span
                      className={
                        sale.status === 'voided'
                          ? 'rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700'
                          : 'rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700'
                      }
                    >
                      {STATUS_LABEL[sale.status] ?? sale.status}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
