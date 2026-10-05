import { withAuth } from '@workos-inc/authkit-nextjs';
import { BusinessAppShell } from '../components/business-app-shell';
import { PageHeader } from '../components/page-header';
import { DirectorySettingsConsole } from './directory-settings-console';
export default async function DirectorySettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ tenantId?: string }>;
}) {
  const { user } = await withAuth({ ensureSignedIn: true }),
    { tenantId = '' } = await searchParams;
  return (
    <BusinessAppShell
      user={{ firstName: user.firstName, lastName: user.lastName, email: user.email }}
    >
      <div className="business-screen">
        <PageHeader
          eyebrow="Découverte"
          title="Annuaire public"
          description="Choisissez les informations publiques de votre enseigne et de vos magasins."
        />
        <form method="get" className="context-form">
          <label>
            Tenant
            <input name="tenantId" defaultValue={tenantId} required />
          </label>
          <button>Charger</button>
        </form>
        {tenantId ? (
          <DirectorySettingsConsole key={tenantId} tenantId={tenantId} />
        ) : (
          <p>Sélectionnez votre tenant.</p>
        )}
      </div>
    </BusinessAppShell>
  );
}
