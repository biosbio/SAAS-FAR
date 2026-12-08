import { redirect } from 'next/navigation';
import { can, roleLabel } from '@/lib/rbac';
import { getSession } from '@/lib/session';
import { listUsers } from '@/lib/users';
import { UsersPanel } from './users-panel';

export const dynamic = 'force-dynamic';

export default async function UsersPage() {
  const session = await getSession();

  if (!session) redirect('/login');
  if (!session.user.tenantId) redirect('/login');
  if (!can(session.user.role, 'users.manage')) redirect('/dashboard');

  const users = await listUsers(session.user.tenantId, session.user.id);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Utilizadores</h1>
        <p className="mt-1 text-sm text-slate-500">
          {users.length} conta(s) na farmácia. Cada pessoa deve ter a sua
          própria conta.
        </p>
      </div>

      <UsersPanel
        users={users.map((user) => ({
          ...user,
          roleLabel: roleLabel(user.role),
        }))}
        currentUserId={session.user.id}
      />
    </div>
  );
}
