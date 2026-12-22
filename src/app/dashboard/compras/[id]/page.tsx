import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { formatDate, formatDateTime, formatXof } from '@/lib/format';
import { getPurchaseOrder } from '@/lib/purchases';
import { can } from '@/lib/rbac';
import { getSession } from '@/lib/session';
import { OrderActions } from './order-actions';

export const dynamic = 'force-dynamic';

const STATUS_LABEL: Record<string, string> = {
  draft: 'Rascunho',
  ordered: 'Encomendada',
  partial: 'Parcial',
  received: 'Recebida',
  cancelled: 'Anulada',
};

export default async function PurchaseDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const session = await getSession();

  if (!session) redirect('/login');
  if (!session.user.tenantId) redirect('/login');
  if (!can(session.user.role, 'stock.manage')) redirect('/dashboard');

  const detail = await getPurchaseOrder(
    session.user.tenantId,
    session.user.id,
    id,
  );

  if (!detail) notFound();

  const { order, items } = detail;
  const canReceive = order.status === 'ordered' || order.status === 'partial';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            {order.number}
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            {order.supplier_name} · {STATUS_LABEL[order.status] ?? order.status}
            {order.ordered_at
              ? ` · encomendada ${formatDateTime(order.ordered_at)}`
              : ''}
          </p>
        </div>
        <Link
          href="/dashboard/compras"
          className="text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          ← Voltar às compras
        </Link>
      </div>

      {order.notes ? (
        <p className="rounded-xl bg-slate-50 px-4 py-3 text-sm text-slate-600">
          {order.notes}
        </p>
      ) : null}

      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-2.5 font-medium">Produto</th>
              <th className="hidden px-4 py-2.5 font-medium sm:table-cell">
                Lote
              </th>
              <th className="hidden px-4 py-2.5 font-medium md:table-cell">
                Validade
              </th>
              <th className="px-4 py-2.5 text-right font-medium">Qtd.</th>
              <th className="px-4 py-2.5 text-right font-medium">Recebido</th>
              <th className="px-4 py-2.5 text-right font-medium">Custo</th>
              <th className="px-4 py-2.5 text-right font-medium">Total</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {items.map((item) => (
              <tr key={item.id}>
                <td className="px-4 py-2.5 font-medium">{item.product_name}</td>
                <td className="hidden px-4 py-2.5 text-slate-500 sm:table-cell">
                  {item.batch_number ?? '—'}
                </td>
                <td className="hidden px-4 py-2.5 text-slate-500 md:table-cell">
                  {item.expiry_date ? formatDate(item.expiry_date) : '—'}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">
                  {Number(item.quantity)}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums text-slate-600">
                  {item.received_quantity === null
                    ? '—'
                    : Number(item.received_quantity)}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums text-slate-600">
                  {formatXof(item.unit_cost)}
                </td>
                <td className="px-4 py-2.5 text-right font-medium tabular-nums">
                  {formatXof(Number(item.quantity) * Number(item.unit_cost))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="flex justify-between border-t border-slate-100 px-4 py-3 text-base font-semibold">
          <span>Total</span>
          <span className="tabular-nums">{formatXof(order.total)}</span>
        </div>
      </section>

      {canReceive ? (
        <OrderActions
          orderId={order.id}
          items={items.map((item) => ({
            id: item.id,
            productName: item.product_name,
            ordered: Number(item.quantity),
            alreadyReceived: Number(item.received_quantity ?? 0),
          }))}
        />
      ) : null}

      {order.received_at ? (
        <p className="text-xs text-slate-400">
          Recebida em {formatDateTime(order.received_at)}. O stock foi atualizado
          e os movimentos ficaram registados.
        </p>
      ) : null}
    </div>
  );
}
