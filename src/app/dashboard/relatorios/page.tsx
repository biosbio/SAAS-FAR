import { redirect } from 'next/navigation';
import { formatDate, formatNumber, formatXof } from '@/lib/format';
import { getReports } from '@/lib/reports';
import { can } from '@/lib/rbac';
import { getSession } from '@/lib/session';

export const dynamic = 'force-dynamic';

const METHOD_LABEL: Record<string, string> = {
  cash: 'Dinheiro',
  orange_money: 'Orange Money',
  teletaku: 'Teletaku',
  psi_cedeao: 'PSI / CEDEAO',
  card: 'Cartão',
  bank_transfer: 'Transferência',
  credit: 'Fiado',
};

export default async function ReportsPage() {
  const session = await getSession();

  if (!session) redirect('/login');
  if (!session.user.tenantId) redirect('/login');
  if (!can(session.user.role, 'reports.view')) redirect('/dashboard');

  const data = await getReports(session.user.tenantId, session.user.id);
  const max = Math.max(...data.daily.map((point) => Number(point.total)), 1);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Relatórios</h1>
        <p className="mt-1 text-sm text-slate-500">
          Vendas dos últimos 7 dias e resumo do mês.
        </p>
      </div>

      <form
        className="flex flex-wrap items-end gap-2 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm print:hidden"
        action="/api/exports/vendas"
      >
        <div>
          <label htmlFor="from" className="mb-1 block text-xs font-medium text-slate-500">
            De
          </label>
          <input
            id="from"
            name="from"
            type="date"
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm outline-none focus:border-brand-500"
          />
        </div>
        <div>
          <label htmlFor="to" className="mb-1 block text-xs font-medium text-slate-500">
            Até
          </label>
          <input
            id="to"
            name="to"
            type="date"
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm outline-none focus:border-brand-500"
          />
        </div>
        <button
          type="submit"
          className="rounded-lg bg-slate-900 px-3 py-1.5 text-sm font-semibold text-white hover:bg-slate-700"
        >
          Exportar vendas
        </button>
        <button
          type="submit"
          formAction="/api/exports/stock"
          className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100"
        >
          Exportar stock
        </button>
        <button
          type="submit"
          formAction="/api/exports/caixa"
          className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100"
        >
          Exportar caixa
        </button>
        <p className="w-full text-xs text-slate-400">
          Ficheiros CSV (abrem no Excel). Sem datas, exporta os últimos 30 dias.
        </p>
      </form>

      <section className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Vendas no mês
          </p>
          <p className="mt-2 text-2xl font-semibold tabular-nums">
            {formatXof(data.month.total)}
          </p>
          <p className="mt-1 text-xs text-slate-400">
            {formatNumber(data.month.sales)} transações
          </p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Ticket médio
          </p>
          <p className="mt-2 text-2xl font-semibold tabular-nums">
            {formatXof(data.month.average)}
          </p>
          <p className="mt-1 text-xs text-slate-400">no mês corrente</p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Produtos vendidos (30d)
          </p>
          <p className="mt-2 text-2xl font-semibold tabular-nums">
            {formatNumber(
              data.topProducts.reduce(
                (sum, product) => sum + Number(product.quantity),
                0,
              ),
            )}
          </p>
          <p className="mt-1 text-xs text-slate-400">
            {data.topProducts.length} referências
          </p>
        </div>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <h2 className="text-sm font-semibold">Vendas por dia</h2>
        <div className="mt-4 flex h-40 items-end gap-2">
          {data.daily.map((point) => {
            const height = Math.max(
              Math.round((Number(point.total) / max) * 100),
              Number(point.total) > 0 ? 4 : 1,
            );

            return (
              <div
                key={point.day}
                className="flex flex-1 flex-col items-center gap-1"
                title={`${formatDate(point.day)}: ${formatXof(point.total)}`}
              >
                <span className="text-[10px] tabular-nums text-slate-400">
                  {point.sales}
                </span>
                <div
                  className="w-full rounded-t bg-brand-500"
                  style={{ height: `${height}%` }}
                />
                <span className="text-[10px] text-slate-400">
                  {point.day.slice(8, 10)}/{point.day.slice(5, 7)}
                </span>
              </div>
            );
          })}
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
          <header className="border-b border-slate-100 px-4 py-3">
            <h2 className="text-sm font-semibold">Mais vendidos (30 dias)</h2>
          </header>
          {data.topProducts.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-slate-400">
              Sem vendas no período.
            </p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {data.topProducts.map((product) => (
                <li
                  key={product.name}
                  className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm"
                >
                  <span className="min-w-0 truncate">{product.name}</span>
                  <span className="whitespace-nowrap text-right">
                    <span className="block font-medium tabular-nums">
                      {formatXof(product.revenue)}
                    </span>
                    <span className="block text-xs text-slate-400">
                      {formatNumber(product.quantity)} un.
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
          <header className="border-b border-slate-100 px-4 py-3">
            <h2 className="text-sm font-semibold">Meios de pagamento (30d)</h2>
          </header>
          {data.methods.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-slate-400">
              Sem pagamentos no período.
            </p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {data.methods.map((method) => (
                <li
                  key={method.method}
                  className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm"
                >
                  <span className="text-slate-600">
                    {METHOD_LABEL[method.method] ?? method.method}
                  </span>
                  <span className="text-right">
                    <span className="block font-medium tabular-nums">
                      {formatXof(method.total)}
                    </span>
                    <span className="block text-xs text-slate-400">
                      {method.count} pagamento(s)
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
