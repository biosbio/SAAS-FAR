import Link from 'next/link';
import { redirect } from 'next/navigation';
import { listBatches } from '@/lib/catalog';
import { formatDate, formatNumber, formatXof } from '@/lib/format';
import { can } from '@/lib/rbac';
import { getSession } from '@/lib/session';

export const dynamic = 'force-dynamic';

export default async function StockPage({
  searchParams,
}: {
  searchParams: Promise<{ exp?: string }>;
}) {
  const session = await getSession();

  if (!session) redirect('/login');
  if (!session.user.tenantId) redirect('/login');
  // Lotes e custos só com stock.manage (61).
  if (!can(session.user.role, 'stock.manage')) redirect('/dashboard');

  const params = await searchParams;
  const days = params.exp === '0' ? null : Number(params.exp ?? 90);

  const batches = await listBatches(
    session.user.tenantId,
    session.user.id,
    { expiringDays: days ?? undefined, limit: 200, role: session.user.role },
  );

  const today = new Date();
  const totalUnits = batches.reduce(
    (sum, batch) => sum + Number(batch.quantity_available),
    0,
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Stock</h1>
          <p className="mt-1 text-sm text-slate-500">
            {batches.length} lote(s) com stock · {formatNumber(totalUnits)}{' '}
            unidade(s)
            {days ? ` · a expirar em ${days} dias` : ' · todas as validades'}.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex gap-1 rounded-lg border border-slate-300 bg-white p-0.5 text-xs">
            {[30, 90, 180, 0].map((value) => (
              <Link
                key={value}
                href={`/dashboard/stock?exp=${value}`}
                className={
                  (value === 0 ? !days : days === value)
                    ? 'rounded-md bg-slate-900 px-2.5 py-1 font-medium text-white'
                    : 'rounded-md px-2.5 py-1 font-medium text-slate-600 hover:bg-slate-100'
                }
              >
                {value === 0 ? 'Todas' : `${value}d`}
              </Link>
            ))}
          </div>

          <Link
            href="/dashboard/stock/entrada"
            className="rounded-lg bg-brand-600 px-3 py-1.5 text-sm font-semibold text-white transition hover:bg-brand-700"
          >
            Entrada de stock
          </Link>
        </div>
      </div>

      <section className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
        {batches.length === 0 ? (
          <p className="px-4 py-10 text-center text-sm text-slate-400">
            Sem lotes para mostrar.
          </p>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">Produto</th>
                <th className="px-4 py-2.5 font-medium">Lote</th>
                <th className="px-4 py-2.5 font-medium">Validade</th>
                <th className="px-4 py-2.5 text-right font-medium">Qtd.</th>
                <th className="hidden px-4 py-2.5 text-right font-medium sm:table-cell">
                  Custo
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {batches.map((batch) => {
                const expiry = batch.expiry_date
                  ? new Date(`${batch.expiry_date}T00:00:00`)
                  : null;
                const daysLeft = expiry
                  ? Math.ceil(
                      (expiry.getTime() - today.getTime()) / 86_400_000,
                    )
                  : null;
                const critical = daysLeft !== null && daysLeft <= 30;

                return (
                  <tr key={batch.id} className="hover:bg-slate-50">
                    <td className="px-4 py-2.5 font-medium">
                      {batch.product_name}
                    </td>
                    <td className="px-4 py-2.5 text-slate-600">
                      {batch.batch_number}
                    </td>
                    <td className="px-4 py-2.5">
                      {batch.expiry_date ? (
                        <span
                          className={
                            critical
                              ? 'rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700'
                              : 'text-slate-600'
                          }
                        >
                          {formatDate(batch.expiry_date)}
                          {daysLeft !== null
                            ? ` (${daysLeft < 0 ? 'expirado' : `${daysLeft}d`})`
                            : ''}
                        </span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums">
                      {formatNumber(batch.quantity_available)}
                    </td>
                    <td className="hidden px-4 py-2.5 text-right tabular-nums text-slate-500 sm:table-cell">
                      {formatXof(batch.cost_price)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
