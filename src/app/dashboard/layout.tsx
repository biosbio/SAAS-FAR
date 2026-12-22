import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getSession } from '@/lib/session';
import { can, roleLabel, type Action } from '@/lib/rbac';
import { LogoutButton, OfflineStorageGuard } from './logout-button';
import { getTenantBranding, paletteCssVars } from '@/lib/branding';
import type { CSSProperties } from 'react';

export const dynamic = 'force-dynamic';

const NAV = [
  { href: '/dashboard', label: 'Painel' },
  { href: '/dashboard/vendas', label: 'Vendas', action: 'sales.create' as const },
  { href: '/dashboard/stock', label: 'Stock', action: 'stock.manage' as const },
  {
    href: '/dashboard/compras',
    label: 'Compras',
    action: 'stock.manage' as const,
  },
  { href: '/dashboard/produtos', label: 'Produtos', action: 'stock.manage' as const },
  { href: '/dashboard/clientes', label: 'Clientes', action: 'sales.create' as const },
  {
    href: '/dashboard/fornecedores',
    label: 'Fornecedores',
    action: 'stock.manage' as const,
  },
  { href: '/dashboard/caixa', label: 'Caixa', action: 'cash.close' as const },
  {
    href: '/dashboard/receitas',
    label: 'Receitas',
    action: 'reports.view' as const,
  },
  {
    href: '/dashboard/relatorios',
    label: 'Relatórios',
    action: 'reports.view' as const,
  },
  {
    href: '/dashboard/utilizadores',
    label: 'Utilizadores',
    action: 'users.manage' as const,
  },
  {
    href: '/dashboard/auditoria',
    label: 'Auditoria',
    action: 'users.manage' as const,
  },
  {
    href: '/dashboard/configuracoes',
    label: 'Configurações',
    action: 'settings.manage' as const,
  },
  { href: '/dashboard/perfil', label: 'Perfil' },
];

export default async function DashboardLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const session = await getSession();

  if (!session) redirect('/login');
  if (!session.mfaVerified) redirect('/mfa');

  const items = session.user.tenantId
    ? NAV.filter((item) => {
        const action = (item as { action?: Action }).action;
        return !action || can(session.user.role, action);
      })
    : [
        { href: '/dashboard', label: 'Painel' },
        { href: '/dashboard/suporte', label: 'Suporte' },
      ];

  const branding = session.user.tenantId
    ? await getTenantBranding(session.user.tenantId, session.user.id).catch(() => null)
    : null;

  return (
    <div
      className="flex min-h-screen flex-col"
      style={branding ? (paletteCssVars(branding.palette) as CSSProperties) : undefined}
    >
      {/* Liga cópias/fila offline do POS a este utilizador/farmácia e
          apaga as do anterior em caso de troca de conta. */}
      <OfflineStorageGuard
        identity={
          session.user.tenantId
            ? {
                tenantId: session.user.tenantId,
                userId: session.user.id,
                role: session.user.role,
                email: session.user.email,
                fullName: session.user.fullName,
                tenantSlug: session.user.tenantSlug,
              }
            : null
        }
      />
      <header className="border-b border-slate-200 bg-white print:hidden">
        <div className="mx-auto flex max-w-6xl items-center gap-4 px-4 py-3">
          <Link href="/dashboard" className="flex items-center gap-2">
            {branding?.hasLogo ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={`/api/branding/logo?v=${branding.logoVersion ?? 0}`}
                alt="Logo da farmácia"
                className="h-9 w-9 rounded-xl object-contain"
              />
            ) : (
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-600 text-sm font-bold text-white">
                SF
              </span>
            )}
            <span className="hidden text-sm font-semibold sm:block">
              {branding?.hasLogo
                ? (session.user.tenantName ?? 'SAAS-FAR')
                : 'SAAS-FAR'}
            </span>
          </Link>

          <nav className="flex flex-1 items-center gap-1 overflow-x-auto text-sm">
            {items.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className="whitespace-nowrap rounded-lg px-3 py-1.5 font-medium text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
              >
                {item.label}
              </Link>
            ))}
          </nav>

          <div className="hidden text-right sm:block">
            <p className="text-sm font-medium leading-tight">
              {session.user.fullName}
            </p>
            <p className="text-xs text-slate-500">
              {roleLabel(session.user.role)}
              {session.user.tenantName ? ` · ${session.user.tenantName}` : ''}
            </p>
          </div>

          <LogoutButton />
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6">
        {children}
      </main>

      <footer className="border-t border-slate-200 bg-white print:hidden">
        <div className="mx-auto max-w-6xl px-4 py-3 text-xs text-slate-400">
          SAAS-FAR · {session.user.tenantName ?? 'Suporte'} · Guiné-Bissau
        </div>
      </footer>
    </div>
  );
}
