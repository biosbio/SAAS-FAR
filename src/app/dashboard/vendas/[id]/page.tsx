import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { formatDateTime, formatXof } from '@/lib/format';
import { can } from '@/lib/rbac';
import { getSale } from '@/lib/sales';
import { getSession } from '@/lib/session';
import { VoidForm } from './void-form';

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

export default async function SaleDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const session = await getSession();

  if (!session) redirect('/login');
  if (!session.user.tenantId) redirect('/login');

  const detail = await getSale(session.user.tenantId, session.user.id, id);

  if (!detail) notFound();

  const { sale, items, payments } = detail;
  const voided = sale.status === 'voided';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            Venda {sale.series}/{sale.number}
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            {formatDateTime(sale.created_at)}
            {sale.cashier ? ` · ${sale.cashier}` : ''}
          </p>
        </div>
        <Link
          href="/dashboard/vendas"
          className="text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          ← Voltar às vendas
        </Link>
      </div>

      {voided ? (
        <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <p className="font-semibold">Venda anulada</p>
          <p className="mt-1">{sale.void_reason}</p>
        </div>
      ) : null}

      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-2.5 font-medium">Artigo</th>
              <th className="hidden px-4 py-2.5 font-medium sm:table-cell">
                Lote
              </th>
              <th className="px-4 py-2.5 text-right font-medium">Qtd.</th>
              <th className="px-4 py-2.5 text-right font-medium">Preço</th>
              <th className="px-4 py-2.5 text-right font-medium">Total</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {items.map((item) => (
              <tr key={item.id}>
                <td className="px-4 py-2.5 font-medium">{item.description}</td>
                <td className="hidden px-4 py-2.5 text-slate-500 sm:table-cell">
                  {item.batch_number ?? '—'}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">
                  {Number(item.quantity)}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums text-slate-600">
                  {formatXof(item.unit_price)}
                </td>
                <td className="px-4 py-2.5 text-right font-medium tabular-nums">
                  {formatXof(item.line_total)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="space-y-1.5 border-t border-slate-100 px-4 py-3 text-sm">
          <div className="flex justify-between">
            <span className="text-slate-600">Subtotal</span>
            <span className="tabular-nums">{formatXof(sale.subtotal)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-600">Desconto</span>
            <span className="tabular-nums">{formatXof(sale.discount)}</span>
          </div>
          <div className="flex justify-between border-t border-slate-100 pt-1.5 text-base font-semibold">
            <span>Total</span>
            <span className="tabular-nums">{formatXof(sale.total)}</span>
          </div>
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <h2 className="text-sm font-semibold">Pagamentos</h2>
          <ul className="mt-3 space-y-2">
            {payments.map((payment) => (
              <li
                key={payment.id}
                className="flex items-center justify-between text-sm"
              >
                <span className="text-slate-600">
                  {METHOD_LABEL[payment.method] ?? payment.method}
                  {payment.reference ? ` · ${payment.reference}` : ''}
                </span>
                <span className="font-medium tabular-nums">
                  {formatXof(payment.amount)}
                </span>
              </li>
            ))}
          </ul>
        </section>

        {!voided && can(session.user.role, 'sales.void') ? (
          <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <h2 className="text-sm font-semibold">Anular venda</h2>
            <p className="mt-1 text-xs text-slate-500">
              A venda fica registada e o stock é reposto. A operação fica na
              auditoria.
            </p>
            <VoidForm saleId={sale.id} />
          </section>
        ) : null}
      </div>
    </div>
  );
}
