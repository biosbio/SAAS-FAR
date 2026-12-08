import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getDashboardData } from '@/lib/dashboard';
import { formatDateTime, formatNumber, formatXof } from '@/lib/format';
import { getSession } from '@/lib/session';

export const dynamic = 'force-dynamic';

export default async function DashboardPage() {
  const session = await getSession();

  if (!session) redirect('/login');

  if (!session.user.tenantId) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold tracking-tight">
          Consola de suporte
        </h1>
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <p className="text-sm text-slate-600">
            Esta conta é de suporte interno e não pertence a nenhuma farmácia.
            O acesso a dados de um cliente exige uma autorização temporária
            registada em auditoria.
          </p>
          <p className="mt-3 text-sm text-slate-500">
            A consola de suporte com pedidos de acesso temporário está em{' '}
            <a href="/dashboard/suporte" className="font-medium text-brand-700 hover:underline">
              /dashboard/suporte
            </a>
            .
          </p>
        </div>
      </div>
    );
  }

  const data = await getDashboardData(session.user.tenantId, session.user.id);

  const kpis = [
    {
      label: 'Vendas hoje',
      value: formatXof(data.kpis.vendasHoje),
      hint: `${formatNumber(data.kpis.nVendasHoje)} transações`,
    },
    {
      label: 'Produtos ativos',
      value: formatNumber(data.kpis.produtos),
      hint: 'catálogo da farmácia',
    },
    {
      label: 'A expirar (90 dias)',
      value: formatNumber(data.kpis.aExpirar),
      hint: 'lotes com stock',
    },
    {
      label: 'Stock baixo',
      value: formatNumber(data.kpis.stockBaixo),
      hint: 'abaixo do mínimo',
    },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">
          Bom dia, {session.user.fullName.split(' ')[0]}
        </h1>
        <p className="mt-1 text-sm text-slate-500">
          Resumo de {session.user.tenantName ?? 'a farmácia'}.
        </p>
      </div>

      <section className="grid gap-2 sm:grid-cols-3">
        <Link
          href="/dashboard/vendas/nova"
          className="rounded-xl bg-brand-600 px-4 py-3 text-sm font-semibold text-white transition hover:bg-brand-700"
        >
          Nova venda
        </Link>
        <Link
          href="/dashboard/stock/entrada"
          className="rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-100"
        >
          Entrada de stock
        </Link>
        <Link
          href="/dashboard/caixa"
          className="rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-100"
        >
          Caixa do turno
        </Link>
      </section>

      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {kpis.map((kpi) => (
          <div
            key={kpi.label}
            className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
          >
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
              {kpi.label}
            </p>
            <p className="mt-2 text-2xl font-semibold tabular-nums">
              {kpi.value}
            </p>
            <p className="mt-1 text-xs text-slate-400">{kpi.hint}</p>
          </div>
        ))}
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
          <header className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
            <h2 className="text-sm font-semibold">Vendas recentes</h2>
            <span className="text-xs text-slate-400">últimas 5</span>
          </header>

          {data.recentes.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-slate-400">
              Ainda não há vendas registadas.
            </p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {data.recentes.map((sale) => (
                <li
                  key={sale.id}
                  className="flex items-center justify-between gap-3 px-4 py-2.5"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">
                      {sale.series}/{sale.number}
                    </p>
                    <p className="text-xs text-slate-400">
                      {formatDateTime(sale.created_at)}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-sm font-semibold tabular-nums">
                      {formatXof(sale.total)}
                    </p>
                    <p className="text-xs text-slate-400">{sale.status}</p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
          <header className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
            <h2 className="text-sm font-semibold">Lotes a expirar</h2>
            <span className="text-xs text-slate-400">próximos 90 dias</span>
          </header>

          {data.alertas.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-slate-400">
              Sem lotes a expirar. Bom trabalho.
            </p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {data.alertas.map((batch) => (
                <li
                  key={`${batch.batch_number}-${batch.expiry_date}`}
                  className="flex items-center justify-between gap-3 px-4 py-2.5"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{batch.name}</p>
                    <p className="text-xs text-slate-400">
                      Lote {batch.batch_number}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-sm font-medium tabular-nums">
                      {batch.expiry_date ?? '—'}
                    </p>
                    <p className="text-xs text-slate-400">
                      {formatNumber(batch.quantity_available)} un.
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
