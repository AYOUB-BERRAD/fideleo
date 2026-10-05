import { withAuth } from '@workos-inc/authkit-nextjs';
import { BusinessAppShell } from '../components/business-app-shell';
import { PageHeader } from '../components/page-header';
import { CampaignsConsole } from './campaigns-console';
export default async function CampaignsPage({
  searchParams,
}: {
  searchParams: Promise<{ tenantId?: string }>;
}) {
  const { user } = await withAuth({ ensureSignedIn: true });
  const { tenantId = '' } = await searchParams;
  return (
    <BusinessAppShell
      user={{ firstName: user.firstName, lastName: user.lastName, email: user.email }}
    >
      <div className="business-screen">
        <PageHeader
          eyebrow="Relation client"
          title="Campagnes"
          description="Composez, approuvez et préparez vos campagnes. La livraison est désactivée."
        />
        <form method="get" className="context-form">
          <label htmlFor="campaign-tenant">Tenant</label>
          <input id="campaign-tenant" name="tenantId" defaultValue={tenantId} required />
          <button type="submit">Charger les campagnes</button>
        </form>
        {tenantId ? (
          <CampaignsConsole key={tenantId} tenantId={tenantId} />
        ) : (
          <p>Sélectionnez votre tenant pour consulter ses campagnes.</p>
        )}
      </div>
    </BusinessAppShell>
  );
}
