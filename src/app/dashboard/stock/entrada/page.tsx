import Link from 'next/link';
import { redirect } from 'next/navigation';
import { listSuppliers } from '@/lib/catalog';
import { formatDateTime, formatNumber } from '@/lib/format';
import { can } from '@/lib/rbac';
import { getSession } from '@/lib/session';
import { listMovements } from '@/lib/stock';
import { ReceiptForm } from './receipt-form';

export const dynamic = 'force-dynamic';

const MOVEMENT_LABEL: Record<string, string> = {
  purchase_in: 'Entrada',
  sale_out: 'Venda',
  return_in: 'Devolução',
  adjustment: 'Ajuste',
  loss: 'Perda',
  initial: 'Inicial',
  transfer_in: 'Transferência',
  transfer_out: 'Transferência',
};

export default async function StockReceiptPage() {
  const session = await getSession();

  if (!session) redirect('/login');
  if (!session.user.tenantId) redirect('/login');
  if (!can(session.user.role, 'stock.manage')) redirect('/dashboard/stock');

  const [suppliers, movements] = await Promise.all([
    listSuppliers(session.user.tenantId, session.user.id),
    listMovements(session.user.tenantId, session.user.id, 15),
  ]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            Entrada de stock
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Registe o lote recebido. O stock é atualizado automaticamente.
          </p>
        </div>
        <Link
          href="/dashboard/stock"
          className="text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          ← Voltar ao stock
        </Link>
      </div>

      <ReceiptForm suppliers={suppliers} />

      <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
        <header className="border-b border-slate-100 px-4 py-3">
          <h2 className="text-sm font-semibold">Últimos movimentos</h2>
        </header>
        {movements.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-slate-400">
            Sem movimentos registados.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {movements.map((movement) => (
              <li
                key={movement.id}
                className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm"
              >
                <div className="min-w-0">
                  <p className="truncate font-medium">{movement.product_name}</p>
                  <p className="text-xs text-slate-400">
                    {MOVEMENT_LABEL[movement.type] ?? movement.type}
                    {movement.batch_number ? ` · lote ${movement.batch_number}` : ''}
                    {' · '}
                    {formatDateTime(movement.created_at)}
                  </p>
                </div>
                <span
                  className={
                    Number(movement.quantity) >= 0
                      ? 'font-semibold tabular-nums text-emerald-700'
                      : 'font-semibold tabular-nums text-red-700'
                  }
                >
                  {Number(movement.quantity) > 0 ? '+' : ''}
                  {formatNumber(movement.quantity)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
