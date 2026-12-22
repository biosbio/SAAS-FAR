import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getCustomerAccount } from '@/lib/credit';
import { formatDateTime, formatXof } from '@/lib/format';
import { can } from '@/lib/rbac';
import { getSession } from '@/lib/session';
import { PaymentForm } from './payment-form';
import { ValidatePaymentButton } from '../../caixa/validate-payment-button';
import { CreditLimitForm } from './credit-limit-form';

export const dynamic = 'force-dynamic';

const METHOD_LABEL: Record<string, string> = {
  cash: 'Dinheiro',
  orange_money: 'Orange Money',
  teletaku: 'Teletaku',
  psi_cedeao: 'PSI / CEDEAO',
  card: 'Cartão',
  bank_transfer: 'Transferência',
};

export default async function CustomerAccountPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const session = await getSession();

  if (!session) redirect('/login');
  if (!session.user.tenantId) redirect('/login');

  const account = await getCustomerAccount(
    session.user.tenantId,
    session.user.id,
    id,
    session.user.role,
  );

  if (!account) notFound();

  const balance = Number(account.balance ?? 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            {account.customer.name}
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            {account.customer.phone ?? account.customer.email ?? 'Sem contacto'}
          </p>
        </div>
        <Link
          href="/dashboard/clientes"
          className="text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          ← Voltar aos clientes
        </Link>
      </div>

      {!account.financialsVisible ? (
        <p className="rounded-2xl border border-slate-200 bg-white px-4 py-6 text-sm text-slate-500 shadow-sm">
          Dívida, limite de fiado e histórico são visíveis apenas para
          farmacêutico, gerente ou administrador.
        </p>
      ) : (
        <>
      <section className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Dívida (fiado)
          </p>
          <p
            className={
              balance > 0
                ? 'mt-2 text-2xl font-semibold tabular-nums text-amber-700'
                : 'mt-2 text-2xl font-semibold tabular-nums'
            }
          >
            {formatXof(account.balance ?? '0')}
          </p>
          <p className="mt-1 text-xs text-slate-400">
            {balance > 0 ? 'por regularizar' : 'sem dívida'}
          </p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Vendas a crédito
          </p>
          <p className="mt-2 text-2xl font-semibold tabular-nums">
            {account.creditSales.length}
          </p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Pagamentos recebidos
          </p>
          <p className="mt-2 text-2xl font-semibold tabular-nums">
            {account.payments.length}
          </p>
        </div>
      </section>

      {can(session.user.role, 'payments.validate') ? (
        <PaymentForm
          customerId={account.customer.id}
          balance={account.balance ?? '0'}
        />
      ) : (
        <p className="text-xs text-slate-400">
          Pagamentos de dívida são registados por um gerente ou
          administrador, com a caixa aberta.
        </p>
      )}
      {Number(account.rawBalance ?? 0) < 0 ? (
        <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Saldo negativo de{' '}
          {formatXof(Math.abs(Number(account.rawBalance ?? 0)))}: fiado
          anulado depois de pago por compensar. Verifique o reembolso
          registado na anulação — este valor não é utilizável como novo
          fiado.
        </p>
      ) : null}

      {session.user.role === 'pharmacy_admin' ||
      session.user.role === 'manager' ? (
        <CreditLimitForm
          customerId={account.customer.id}
          currentLimit={account.customer.credit_limit ?? '0'}
        />
      ) : (
        <p className="text-xs text-slate-400">
          Limite de fiado autorizado:{' '}
          {formatXof(account.customer.credit_limit ?? '0')}
        </p>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
          <header className="border-b border-slate-100 px-4 py-3">
            <h2 className="text-sm font-semibold">Vendas a crédito</h2>
          </header>
          {account.creditSales.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-slate-400">
              Sem vendas a crédito.
            </p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {account.creditSales.map((sale) => (
                <li
                  key={sale.id}
                  className="flex items-center justify-between gap-3 px-4 py-2.5"
                >
                  <div className="min-w-0">
                    <Link
                      href={`/dashboard/vendas/${sale.id}`}
                      className="block truncate text-sm font-medium text-brand-700 hover:underline"
                    >
                      {sale.number}
                    </Link>
                    <p className="text-xs text-slate-400">
                      {formatDateTime(sale.created_at)}
                    </p>
                  </div>
                  <span className="text-sm font-semibold tabular-nums">
                    {formatXof(sale.credit)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
          <header className="border-b border-slate-100 px-4 py-3">
            <h2 className="text-sm font-semibold">Pagamentos</h2>
          </header>
          {account.payments.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-slate-400">
              Sem pagamentos registados.
            </p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {account.payments.map((payment) => (
                <li
                  key={payment.id}
                  className="flex items-center justify-between gap-3 px-4 py-2.5"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">
                      {METHOD_LABEL[payment.method] ?? payment.method}
                      {payment.reference ? ` · ${payment.reference}` : ''}
                    </p>
                    <p className="text-xs text-slate-400">
                      {formatDateTime(payment.created_at)}
                      {payment.received_by_name
                        ? ` · ${payment.received_by_name}`
                        : ''}
                      {payment.status === 'pending'
                        ? ' · por validar (ainda não baixa a dívida)'
                        : payment.status === 'rejected'
                          ? ` · rejeitado${payment.rejected_by_name ? ` por ${payment.rejected_by_name}` : ''} (a dívida mantém-se)`
                          : payment.confirmed_by_name
                            ? ` · validado por ${payment.confirmed_by_name}`
                            : ''}
                    </p>
                    {payment.status === 'rejected' &&
                    payment.rejection_reason ? (
                      <p className="text-xs text-red-700">
                        Motivo: {payment.rejection_reason}
                      </p>
                    ) : null}
                    {payment.status === 'pending' &&
                    can(session.user.role, 'payments.validate') &&
                    payment.received_by !== session.user.id ? (
                      <ValidatePaymentButton
                        kind="customer"
                        ownerId={account.customer.id}
                        paymentId={payment.id}
                      />
                    ) : null}
                  </div>
                  <span
                    className={
                      payment.status === 'pending'
                        ? 'text-sm font-semibold tabular-nums text-amber-700'
                        : payment.status === 'rejected'
                          ? 'text-sm font-semibold tabular-nums text-red-700 line-through'
                          : 'text-sm font-semibold tabular-nums text-emerald-700'
                    }
                  >
                    {formatXof(payment.amount)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
        </>
      )}
    </div>
  );
}
