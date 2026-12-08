import { redirect } from 'next/navigation';
import { can } from '@/lib/rbac';
import { getSession } from '@/lib/session';
import { Pos } from './pos';

export const dynamic = 'force-dynamic';

export default async function NewSalePage() {
  const session = await getSession();

  if (!session) redirect('/login');
  if (!session.user.tenantId) redirect('/login');
  if (!can(session.user.role, 'sales.create')) redirect('/dashboard/vendas');

  return <Pos />;
}
