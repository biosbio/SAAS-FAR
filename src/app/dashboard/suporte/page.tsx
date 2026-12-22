import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { formatDateTime } from '@/lib/format';
import { getSession } from '@/lib/session';
import { listPharmacies, listPlans } from '@/lib/onboarding';
import { listSupportAccess, listTenantsForSupport } from '@/lib/support';
import { PharmacyPanel } from './pharmacy-panel';
import { SupportPanel } from './support-panel';

export const dynamic = 'force-dynamic';

// Defesa em profundidade: nunca indexar a consola de suporte (a proteção
// real é a sessão + papel + MFA verificados no servidor).
export const metadata: Metadata = {
  title: 'Consola de suporte — SAAS-FAR',
  robots: { index: false, follow: false, noarchive: true },
};

export default async function SupportPage() {
  const session = await getSession();

  if (!session) redirect('/login');
  if (session.user.role !== 'support_operator') redirect('/dashboard');

  const [tenants, access, plans, pharmacies] = await Promise.all([
    listTenantsForSupport(session.user.id),
    listSupportAccess(session.user.id),
    listPlans(),
    listPharmacies(),
  ]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">
          Consola de suporte
        </h1>
        <p className="mt-1 text-sm text-slate-500">
          {tenants.length} farmácia(s) na plataforma. Pedir acesso não
          concede nada: fica pendente até o administrador da farmácia
          aprovar. Sem aprovação ativa só se vê nome e slug.
        </p>
      </div>

      <PharmacyPanel
        plans={plans.map((plan) => ({
          id: plan.id,
          name: plan.name,
          priceXof: plan.price_xof,
          billingPeriod: plan.billing_period,
          maxUsers: plan.max_users,
        }))}
        pharmacies={pharmacies.map((pharmacy) => ({
          ...pharmacy,
          periodEnd: pharmacy.periodEnd
            ? new Date(pharmacy.periodEnd).toISOString()
            : null,
          lastActivity: pharmacy.lastActivity
            ? new Date(pharmacy.lastActivity).toISOString()
            : null,
        }))}
      />

      <SupportPanel
        tenants={tenants.map((tenant) => ({
          id: tenant.id,
          slug: tenant.slug,
          name: tenant.name,
          status: tenant.status,
          city: tenant.city,
          plan: tenant.plan,
          users: tenant.users,
          hasActiveGrant: tenant.hasActiveGrant,
        }))}
      />

      <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
        <header className="border-b border-slate-100 px-4 py-3">
          <h2 className="text-sm font-semibold">Os meus pedidos de acesso</h2>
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
                  {formatDateTime(row.granted_at)} · estado:{' '}
                  {row.status === 'pending'
                    ? 'pendente de aprovação da farmácia'
                    : row.status === 'approved'
                      ? `aprovado até ${formatDateTime(row.expires_at)}`
                      : row.status}{' '}
                  · {row.reason}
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
