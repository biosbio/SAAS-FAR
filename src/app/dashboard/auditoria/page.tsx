import { redirect } from 'next/navigation';
import { listAudit } from '@/lib/audit';
import { formatDateTime } from '@/lib/format';
import { can } from '@/lib/rbac';
import { getSession } from '@/lib/session';

export const dynamic = 'force-dynamic';

export default async function AuditPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const session = await getSession();

  if (!session) redirect('/login');
  if (!session.user.tenantId) redirect('/login');
  if (!can(session.user.role, 'users.manage')) redirect('/dashboard');

  const params = await searchParams;
  const search = params.q ?? '';

  const rows = await listAudit(session.user.tenantId, session.user.id, {
    search,
    limit: 100,
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Auditoria</h1>
        <p className="mt-1 text-sm text-slate-500">
          Registo imutável das operações. As entradas não podem ser alteradas
          nem apagadas.
        </p>
      </div>

      <form className="flex gap-2" action="/dashboard/auditoria">
        <input
          name="q"
          defaultValue={search}
          placeholder="Filtrar por ação ou entidade (ex.: sale, auth)"
          className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
        />
        <button
          type="submit"
          className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white transition hover:bg-slate-700"
        >
          Filtrar
        </button>
      </form>

      <section className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
        {rows.length === 0 ? (
          <p className="px-4 py-10 text-center text-sm text-slate-400">
            Sem registos.
          </p>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">Data</th>
                <th className="px-4 py-2.5 font-medium">Ação</th>
                <th className="hidden px-4 py-2.5 font-medium md:table-cell">
                  Entidade
                </th>
                <th className="hidden px-4 py-2.5 font-medium sm:table-cell">
                  Autor
                </th>
                <th className="hidden px-4 py-2.5 font-medium lg:table-cell">
                  Motivo
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((row) => (
                <tr key={row.id} className="hover:bg-slate-50">
                  <td className="whitespace-nowrap px-4 py-2.5 text-slate-600">
                    {formatDateTime(row.created_at)}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-xs font-medium">
                    {row.action}
                  </td>
                  <td className="hidden px-4 py-2.5 text-slate-600 md:table-cell">
                    {row.entity}
                  </td>
                  <td className="hidden px-4 py-2.5 text-slate-600 sm:table-cell">
                    {row.actor ?? '—'}
                    {row.actor_role ? (
                      <span className="block text-xs text-slate-400">
                        {row.actor_role === 'support_operator'
                          ? 'suporte interno'
                          : row.actor_role}
                      </span>
                    ) : null}
                  </td>
                  <td className="hidden max-w-xs px-4 py-2.5 text-slate-500 lg:table-cell">
                    <span className="block truncate">{row.reason ?? '—'}</span>
                    {row.before_data || row.after_data ? (
                      <details className="mt-1">
                        <summary className="cursor-pointer text-xs text-brand-700 hover:underline">
                          detalhes
                        </summary>
                        <pre className="mt-1 max-w-md overflow-x-auto whitespace-pre-wrap break-all rounded bg-slate-50 p-2 text-[11px] text-slate-600">
                          {JSON.stringify(
                            {
                              antes: row.before_data ?? undefined,
                              depois: row.after_data ?? undefined,
                            },
                            null,
                            2,
                          )}
                        </pre>
                      </details>
                    ) : null}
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
