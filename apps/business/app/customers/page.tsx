import { withAuth } from '@workos-inc/authkit-nextjs';
import { BusinessAppShell } from '../components/business-app-shell';
import { loadMerchantSelection } from '../components/merchant-context';
import { MerchantPicker } from '../components/merchant-picker';
import { PageHeader } from '../components/page-header';
import { CustomersConsole } from './customers-console';

export default async function CustomersPage({
  searchParams,
}: {
  searchParams: Promise<{ tenantId?: string; membershipId?: string }>;
}) {
  const { accessToken, user } = await withAuth({ ensureSignedIn: true });
  const { tenantId: requested = '', membershipId } = await searchParams;
  const selection = await loadMerchantSelection(accessToken, requested);
  const { tenantId } = selection;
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
        <MerchantPicker selection={selection} />
        {tenantId ? (
          <CustomersConsole key={tenantId} tenantId={tenantId} initialMembershipId={membershipId} />
        ) : null}
      </div>
    </BusinessAppShell>
  );
}
