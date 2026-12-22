import { redirect } from 'next/navigation';
import { can } from '@/lib/rbac';
import { getSession } from '@/lib/session';
import { getTenantSettings } from '@/lib/settings';
import { listSupportRequestsForTenant } from '@/lib/support';
import { SupportRequests } from './support-requests';
import { SettingsForm } from './settings-form';
import { IdentityForm } from './identity-form';
import { PALETTES, getTenantBranding } from '@/lib/branding';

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

  const branding = await getTenantBranding(session.user.tenantId, session.user.id);
  const supportRequests = await listSupportRequestsForTenant(
    session.user.tenantId,
  );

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

      <IdentityForm
        palettes={PALETTES}
        currentPaletteId={branding.palette.id}
        paletteChosen={branding.paletteChosen}
        hasLogo={branding.hasLogo}
        logoVersion={branding.logoVersion}
        tenantName={settings.name}
      />

      <SettingsForm settings={settings} />

      <SupportRequests
        requests={supportRequests.map((request) => ({
          id: request.id,
          operatorName: request.operator_name,
          operatorEmail: request.operator_email,
          reason: request.reason,
          status: request.status,
          requestedMinutes: request.requested_minutes,
          grantedAt: request.granted_at,
          expiresAt: request.expires_at,
        }))}
      />
    </div>
  );
}
