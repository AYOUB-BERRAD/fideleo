import { withAuth } from '@workos-inc/authkit-nextjs';
import { BusinessAppShell } from '../components/business-app-shell';
import { PageHeader } from '../components/page-header';
import { SegmentsConsole } from './segments-console';
export default async function SegmentsPage({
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
          title="Segments"
          description="Définissez vos groupes de clients et vérifiez leur taille avant toute campagne."
        />
        <form method="get" className="context-form">
          <label htmlFor="segment-tenant">Tenant</label>
          <input id="segment-tenant" name="tenantId" defaultValue={tenantId} required />
          <button type="submit">Charger les segments</button>
        </form>
        {tenantId ? (
          <SegmentsConsole key={tenantId} tenantId={tenantId} />
        ) : (
          <p>Sélectionnez votre tenant pour consulter ses segments.</p>
        )}
      </div>
    </BusinessAppShell>
  );
}
