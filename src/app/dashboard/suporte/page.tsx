import Link from 'next/link';
import { redirect } from 'next/navigation';
import { formatDateTime, formatXof } from '@/lib/format';
import { getSession } from '@/lib/session';
import { listSupportAccess, listTenantsForSupport } from '@/lib/support';
import { SupportPanel } from './support-panel';

export const dynamic = 'force-dynamic';

export default async function SupportPage() {
  const session = await getSession();

  if (!session) redirect('/login');
  if (session.user.role !== 'support_operator') redirect('/dashboard');

  const [tenants, access] = await Promise.all([
    listTenantsForSupport(),
    listSupportAccess(),
  ]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">
          Consola de suporte
        </h1>
        <p className="mt-1 text-sm text-slate-500">
          {tenants.length} farmácia(s) na plataforma. Acesso a dados exige
          autorização registada.
        </p>
      </div>

      <SupportPanel
        tenants={tenants.map((tenant) => ({
          id: tenant.id,
          slug: tenant.slug,
          name: tenant.name,
          status: tenant.status,
          city: tenant.city,
          plan: tenant.plan,
          users: tenant.users,
          sales30d: tenant.sales_30d,
          revenue30d: formatXof(tenant.revenue_30d),
          lastSaleAt: tenant.last_sale_at
            ? formatDateTime(tenant.last_sale_at)
            : null,
        }))}
      />

      <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
        <header className="border-b border-slate-100 px-4 py-3">
          <h2 className="text-sm font-semibold">Acessos registados</h2>
        </header>
        {access.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-slate-400">
            Sem pedidos de acesso.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {access.map((row) => (
              <li key={row.id} className="px-4 py-2.5 text-sm">
                <p className="font-medium">
                  {row.tenant_name} · {row.operator_name}
                </p>
                <p className="text-xs text-slate-400">
                  {formatDateTime(row.granted_at)} →{' '}
                  {formatDateTime(row.expires_at)} · {row.reason}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <p className="text-xs text-slate-400">
        <Link href="/dashboard" className="hover:underline">
          ← Voltar ao painel
        </Link>
      </p>
    </div>
  );
}
