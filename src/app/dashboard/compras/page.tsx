import Link from 'next/link';
import { redirect } from 'next/navigation';
import { listSuppliers } from '@/lib/catalog';
import { formatDate, formatXof } from '@/lib/format';
import { listPurchaseOrders } from '@/lib/purchases';
import { can } from '@/lib/rbac';
import { getSession } from '@/lib/session';
import { OrderForm } from './order-form';

export const dynamic = 'force-dynamic';

const STATUS_LABEL: Record<string, string> = {
  draft: 'Rascunho',
  ordered: 'Encomendada',
  partial: 'Parcial',
  received: 'Recebida',
  cancelled: 'Anulada',
};

export default async function PurchasesPage() {
  const session = await getSession();

  if (!session) redirect('/login');
  if (!session.user.tenantId) redirect('/login');
  if (!can(session.user.role, 'stock.manage')) redirect('/dashboard');

  const [orders, suppliers] = await Promise.all([
    listPurchaseOrders(session.user.tenantId, session.user.id),
    listSuppliers(session.user.tenantId, session.user.id),
  ]);

  const pending = orders.filter(
    (order) => order.status === 'ordered' || order.status === 'partial',
  ).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Compras</h1>
          <p className="mt-1 text-sm text-slate-500">
            {orders.length} encomenda(s) · {pending} por receber.
          </p>
        </div>
        <Link
          href="/dashboard/stock"
          className="text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          ← Stock
        </Link>
      </div>

      <section className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
        {orders.length === 0 ? (
          <p className="px-4 py-10 text-center text-sm text-slate-400">
            Ainda não há encomendas. Crie a primeira abaixo.
          </p>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">Encomenda</th>
                <th className="px-4 py-2.5 font-medium">Fornecedor</th>
                <th className="hidden px-4 py-2.5 text-right font-medium sm:table-cell">
                  Linhas
                </th>
                <th className="px-4 py-2.5 text-right font-medium">Total</th>
                <th className="px-4 py-2.5 font-medium">Estado</th>
                <th className="hidden px-4 py-2.5 font-medium md:table-cell">
                  Data
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {orders.map((order) => (
                <tr key={order.id} className="hover:bg-slate-50">
                  <td className="px-4 py-2.5 font-medium">
                    <Link
                      href={`/dashboard/compras/${order.id}`}
                      className="text-brand-700 hover:underline"
                    >
                      {order.number}
                    </Link>
                  </td>
                  <td className="px-4 py-2.5 text-slate-600">
                    {order.supplier_name}
                  </td>
                  <td className="hidden px-4 py-2.5 text-right tabular-nums text-slate-600 sm:table-cell">
                    {order.item_count}
                  </td>
                  <td className="px-4 py-2.5 text-right font-medium tabular-nums">
                    {formatXof(order.total)}
                  </td>
                  <td className="px-4 py-2.5">
                    <span
                      className={
                        order.status === 'received'
                          ? 'rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700'
                          : order.status === 'cancelled'
                            ? 'rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-500'
                            : 'rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700'
                      }
                    >
                      {STATUS_LABEL[order.status] ?? order.status}
                    </span>
                  </td>
                  <td className="hidden px-4 py-2.5 text-slate-500 md:table-cell">
                    {formatDate(order.created_at)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <OrderForm suppliers={suppliers} />
    </div>
  );
}
