import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getSession } from '@/lib/session';
import { roleLabel } from '@/lib/rbac';
import { LogoutButton } from './logout-button';

export const dynamic = 'force-dynamic';

const NAV = [
  { href: '/dashboard', label: 'Painel' },
  { href: '/dashboard/vendas', label: 'Vendas' },
  { href: '/dashboard/stock', label: 'Stock' },
  { href: '/dashboard/produtos', label: 'Produtos' },
  { href: '/dashboard/caixa', label: 'Caixa' },
  { href: '/dashboard/relatorios', label: 'Relatórios' },
  { href: '/dashboard/utilizadores', label: 'Utilizadores' },
];

export default async function DashboardLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const session = await getSession();

  if (!session) redirect('/login');
  if (!session.mfaVerified) redirect('/mfa');

  return (
    <div className="flex min-h-screen flex-col">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center gap-4 px-4 py-3">
          <Link href="/dashboard" className="flex items-center gap-2">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-600 text-sm font-bold text-white">
              SF
            </span>
            <span className="hidden text-sm font-semibold sm:block">
              SAAS-FAR
            </span>
          </Link>

          <nav className="flex flex-1 items-center gap-1 overflow-x-auto text-sm">
            {(session.user.tenantId ? NAV : NAV.slice(0, 1)).map((item) => (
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

      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto max-w-6xl px-4 py-3 text-xs text-slate-400">
          SAAS-FAR · {session.user.tenantName ?? 'Suporte'} · Guiné-Bissau
        </div>
      </footer>
    </div>
  );
}
