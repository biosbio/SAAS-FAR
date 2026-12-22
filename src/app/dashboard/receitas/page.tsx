import Link from 'next/link';
import { redirect } from 'next/navigation';
import { formatDate, formatDateTime } from '@/lib/format';
import { listPrescriptions } from '@/lib/prescriptions';
import { can } from '@/lib/rbac';
import { getSession } from '@/lib/session';

export const dynamic = 'force-dynamic';

export default async function PrescriptionsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const session = await getSession();

  if (!session) redirect('/login');
  if (!session.user.tenantId) redirect('/login');
  if (!can(session.user.role, 'reports.view')) redirect('/dashboard');

  const { q } = await searchParams;
  const search = q?.trim() ?? '';
  const items = await listPrescriptions(
    session.user.tenantId,
    session.user.id,
    { search },
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Receitas médicas</h1>
        <p className="mt-1 text-sm text-slate-500">
          {items.length} receita(s) registada(s)
          {search ? ` para “${search}”` : ''}.
        </p>
      </div>

      <form className="flex flex-wrap gap-2" action="/dashboard/receitas">
        <input
          name="q"
          defaultValue={search}
          placeholder="Médico ou cliente"
          className="w-full max-w-sm rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
        />
        <button
          type="submit"
          className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-700"
        >
          Procurar
        </button>
      </form>

      <section className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
        {items.length === 0 ? (
          <p className="px-4 py-10 text-center text-sm text-slate-400">
            Ainda não há receitas registadas. As receitas são criadas no momento
            da venda de medicamentos que as exigem.
          </p>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">Médico</th>
                <th className="hidden px-4 py-2.5 font-medium sm:table-cell">
                  Licença
                </th>
                <th className="hidden px-4 py-2.5 font-medium md:table-cell">
                  Cliente
                </th>
                <th className="hidden px-4 py-2.5 font-medium lg:table-cell">
                  Emitida
                </th>
                <th className="px-4 py-2.5 font-medium">Venda</th>
                <th className="hidden px-4 py-2.5 font-medium sm:table-cell">
                  Registada
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((item) => (
                <tr key={item.id} className="hover:bg-slate-50">
                  <td className="px-4 py-2.5 font-medium">{item.doctor_name ?? '—'}</td>
                  <td className="hidden px-4 py-2.5 text-slate-500 sm:table-cell">
                    {item.doctor_license ?? '—'}
                  </td>
                  <td className="hidden px-4 py-2.5 text-slate-600 md:table-cell">
                    {item.customer ?? 'Consumidor final'}
                  </td>
                  <td className="hidden px-4 py-2.5 text-slate-500 lg:table-cell">
                    {item.issued_at ? formatDate(item.issued_at) : '—'}
                  </td>
                  <td className="px-4 py-2.5">
                    {item.sale_id ? (
                      <Link
                        href={`/dashboard/vendas/${item.sale_id}`}
                        className="text-brand-700 hover:underline"
                      >
                        {item.sale_number}
                      </Link>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="hidden px-4 py-2.5 text-slate-500 sm:table-cell">
                    {formatDateTime(item.created_at)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
