import Link from 'next/link';
import { redirect } from 'next/navigation';
import { listCustomers, type CustomerRow } from '@/lib/customers';
import { canSeeCustomerFinancials } from '@/lib/credit';
import { formatDate, formatXof } from '@/lib/format';
import { can } from '@/lib/rbac';
import { getSession } from '@/lib/session';
import { CustomerForm } from './customer-form';

export const dynamic = 'force-dynamic';

export default async function CustomersPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const session = await getSession();

  if (!session) redirect('/login');
  if (!session.user.tenantId) redirect('/login');

  const params = await searchParams;
  const search = params.q ?? '';

  const full = canSeeCustomerFinancials(session.user.role);
  const customers = await listCustomers(
    session.user.tenantId,
    session.user.id,
    { search, role: session.user.role },
  );
  const fullCustomers = full ? (customers as CustomerRow[]) : null;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Clientes</h1>
        <p className="mt-1 text-sm text-slate-500">
          {customers.length} cliente(s). Guarde apenas o necessário.
        </p>
      </div>

      <form className="flex gap-2" action="/dashboard/clientes">
        <input
          name="q"
          defaultValue={search}
          placeholder="Pesquisar por nome ou telefone"
          className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
        />
        <button
          type="submit"
          className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white transition hover:bg-slate-700"
        >
          Procurar
        </button>
      </form>

      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        {customers.length === 0 ? (
          <p className="px-4 py-10 text-center text-sm text-slate-400">
            Nenhum cliente encontrado.
          </p>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">Nome</th>
                <th className="hidden px-4 py-2.5 font-medium sm:table-cell">
                  Contacto
                </th>
                {full ? (
                  <>
                    <th className="px-4 py-2.5 text-right font-medium">Compras</th>
                    <th className="px-4 py-2.5 text-right font-medium">Total</th>
                    <th className="px-4 py-2.5 text-right font-medium">Dívida</th>
                    <th className="hidden px-4 py-2.5 font-medium md:table-cell">
                      Desde
                    </th>
                  </>
                ) : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(fullCustomers ?? customers).map((customer) => (
                <tr key={customer.id} className="hover:bg-slate-50">
                  <td className="px-4 py-2.5 font-medium">
                    <Link
                      href={`/dashboard/clientes/${customer.id}`}
                      className="text-brand-700 hover:underline"
                    >
                      {customer.name}
                    </Link>
                  </td>
                  <td className="hidden px-4 py-2.5 text-slate-600 sm:table-cell">
                    {customer.phone ??
                      ('email' in customer ? customer.email : null) ??
                      '—'}
                  </td>
                  {'balance' in customer ? (
                    <>
                      <td className="px-4 py-2.5 text-right tabular-nums text-slate-600">
                        {customer.sales_count}
                      </td>
                      <td className="px-4 py-2.5 text-right font-medium tabular-nums">
                        {formatXof(customer.total_spent)}
                      </td>
                      <td
                        className={
                          Number(customer.balance) > 0
                            ? 'px-4 py-2.5 text-right font-medium tabular-nums text-amber-700'
                            : 'px-4 py-2.5 text-right tabular-nums text-slate-400'
                        }
                      >
                        {Number(customer.balance) > 0
                          ? formatXof(customer.balance)
                          : '—'}
                      </td>
                      <td className="hidden px-4 py-2.5 text-slate-500 md:table-cell">
                        {formatDate(customer.created_at)}
                      </td>
                    </>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {can(session.user.role, 'sales.create') ? <CustomerForm /> : null}
    </div>
  );
}
