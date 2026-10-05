import { withAuth } from '@workos-inc/authkit-nextjs';
import { BusinessAppShell } from '../components/business-app-shell';
import { PageHeader } from '../components/page-header';
import { CustomersConsole } from './customers-console';

export default async function CustomersPage({
  searchParams,
}: {
  searchParams: Promise<{ tenantId?: string; membershipId?: string }>;
}) {
  const { user } = await withAuth({ ensureSignedIn: true });
  const { tenantId = '', membershipId } = await searchParams;
  return (
    <BusinessAppShell
      user={{ firstName: user.firstName, lastName: user.lastName, email: user.email }}
    >
      <div className="business-screen">
        <PageHeader
          eyebrow="Relation client"
          title="Clients"
          description="Consultez les adhésions et l’historique de votre enseigne."
        />
        <form method="get" className="context-form">
          <label htmlFor="customers-tenant">Tenant</label>
          <input id="customers-tenant" name="tenantId" defaultValue={tenantId} required />
          <button type="submit">Charger les clients</button>
        </form>
        {tenantId ? (
          <CustomersConsole key={tenantId} tenantId={tenantId} initialMembershipId={membershipId} />
        ) : (
          <p>Sélectionnez votre tenant pour consulter ses clients.</p>
        )}
      </div>
    </BusinessAppShell>
  );
}
