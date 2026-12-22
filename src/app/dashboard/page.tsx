import Link from 'next/link';
import { redirect } from 'next/navigation';
import {
  getCashierSummary,
  getDashboardData,
} from '@/lib/dashboard';
import { formatDateTime, formatNumber, formatXof } from '@/lib/format';
import { getExpiryNotice, getOnboardingChecklist } from '@/lib/onboarding';
import { can } from '@/lib/rbac';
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

  const role = session.user.role;
  const canSell = can(role, 'sales.create');
  const canManageStock = can(role, 'stock.manage');
  const canViewReports = can(role, 'reports.view');
  const canCloseCash = can(role, 'cash.close');

  // Vendedor: ecrã do turno. Só vende e fecha a caixa.
  if (canSell && !canViewReports && !canManageStock) {
    const summary = await getCashierSummary(
      session.user.tenantId,
      session.user.id,
    );

    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            Olá, {session.user.fullName.split(' ')[0]}
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            O seu turno em {session.user.tenantName ?? 'a farmácia'}.
          </p>
        </div>

        <section className="grid gap-3 sm:grid-cols-3">
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
              As minhas vendas hoje
            </p>
            <p className="mt-2 text-2xl font-semibold tabular-nums">
              {formatXof(summary.vendasHoje)}
            </p>
            <p className="mt-1 text-xs text-slate-400">
              {formatNumber(summary.nVendasHoje)} transação(ões)
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
              Caixa
            </p>
            <p className="mt-2 text-2xl font-semibold">
              {summary.caixaAberta ? 'Aberta' : 'Fechada'}
            </p>
            <p className="mt-1 text-xs text-slate-400">
              {summary.caixaDesde
                ? `desde ${formatDateTime(summary.caixaDesde)}`
                : 'abra a caixa para começar'}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
              Acesso
            </p>
            <p className="mt-2 text-2xl font-semibold">Vendedor</p>
            <p className="mt-1 text-xs text-slate-400">
              vendas e fecho de caixa
            </p>
          </div>
        </section>

        <section className="grid gap-2 sm:grid-cols-2">
          <Link
            href="/dashboard/vendas/nova"
            className="rounded-xl bg-brand-600 px-4 py-4 text-center text-sm font-semibold text-white transition hover:bg-brand-700"
          >
            Nova venda
          </Link>
          <Link
            href="/dashboard/caixa"
            className="rounded-xl border border-slate-300 bg-white px-4 py-4 text-center text-sm font-semibold text-slate-700 transition hover:bg-slate-100"
          >
            {summary.caixaAberta ? 'Fechar caixa' : 'Abrir caixa'}
          </Link>
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
          <header className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
            <h2 className="text-sm font-semibold">As minhas últimas vendas</h2>
            <Link
              href="/dashboard/vendas"
              className="text-xs font-medium text-brand-700 hover:underline"
            >
              Ver todas
            </Link>
          </header>

          {summary.ultimas.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-slate-400">
              Ainda não registou vendas hoje.
            </p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {summary.ultimas.map((sale) => (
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
      </div>
    );
  }

  const [data, expiry, checklist] = await Promise.all([
    getDashboardData(session.user.tenantId, session.user.id),
    getExpiryNotice(session.user.tenantId),
    role === 'pharmacy_admin'
      ? getOnboardingChecklist(session.user.tenantId, session.user.id)
      : Promise.resolve([]),
  ]);
  const pendingSteps = checklist.filter((step) => !step.done);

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

      {expiry.state === 'expiring' || expiry.state === 'expired' ? (
        <section
          className={`rounded-2xl border px-4 py-3 text-sm ${
            expiry.state === 'expired'
              ? 'border-red-200 bg-red-50 text-red-800'
              : 'border-amber-200 bg-amber-50 text-amber-900'
          }`}
        >
          {expiry.state === 'expired'
            ? 'A validade da subscrição terminou. O sistema continua a funcionar — fale com o suporte para renovar.'
            : `A subscrição expira em ${expiry.daysLeft} dia(s). Fale com o suporte para renovar a tempo.`}
        </section>
      ) : null}

      {pendingSteps.length > 0 ? (
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <h2 className="text-sm font-semibold">
            Primeiros passos ({checklist.length - pendingSteps.length}/
            {checklist.length})
          </h2>
          <ul className="mt-2 space-y-1.5 text-sm">
            {checklist.map((step) => (
              <li key={step.key} className="flex items-center gap-2">
                <span
                  className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                    step.done
                      ? 'bg-emerald-100 text-emerald-700'
                      : 'bg-slate-100 text-slate-500'
                  }`}
                >
                  {step.done ? '✓' : '·'}
                </span>
                {step.done ? (
                  <span className="text-slate-400 line-through">{step.label}</span>
                ) : (
                  <Link href={step.href} className="font-medium text-brand-700 hover:underline">
                    {step.label}
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="grid gap-2 sm:grid-cols-3">
        {canSell ? (
          <Link
            href="/dashboard/vendas/nova"
            className="rounded-xl bg-brand-600 px-4 py-3 text-sm font-semibold text-white transition hover:bg-brand-700"
          >
            Nova venda
          </Link>
        ) : null}
        {canManageStock ? (
          <Link
            href="/dashboard/stock/entrada"
            className="rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-100"
          >
            Entrada de stock
          </Link>
        ) : null}
        {canCloseCash ? (
          <Link
            href="/dashboard/caixa"
            className="rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-100"
          >
            Caixa do turno
          </Link>
        ) : null}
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
