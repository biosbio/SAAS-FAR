import { redirect } from 'next/navigation';
import { can } from '@/lib/rbac';
import { getSession } from '@/lib/session';
import { getTenantSettings } from '@/lib/settings';
import { SettingsForm } from './settings-form';

export const dynamic = 'force-dynamic';

export default async function SettingsPage() {
  const session = await getSession();

  if (!session) redirect('/login');
  if (!session.user.tenantId) redirect('/login');
  if (!can(session.user.role, 'settings.manage')) redirect('/dashboard');

  const settings = await getTenantSettings(
    session.user.tenantId,
    session.user.id,
  );

  if (!settings) redirect('/dashboard');

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">
          Configurações da farmácia
        </h1>
        <p className="mt-1 text-sm text-slate-500">
          Estes dados aparecem nos documentos e no painel.
        </p>
      </div>

      <SettingsForm settings={settings} />
    </div>
  );
}
