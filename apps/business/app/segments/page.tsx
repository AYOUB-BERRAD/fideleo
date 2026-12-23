import { withAuth } from '@workos-inc/authkit-nextjs';
import { BusinessAppShell } from '../components/business-app-shell';
import { loadMerchantSelection } from '../components/merchant-context';
import { MerchantPicker } from '../components/merchant-picker';
import { PageHeader } from '../components/page-header';
import { SegmentsConsole } from './segments-console';
export default async function SegmentsPage({
  searchParams,
}: {
  searchParams: Promise<{ tenantId?: string }>;
}) {
  const { accessToken, user } = await withAuth({ ensureSignedIn: true });
  const { tenantId: requested = '' } = await searchParams;
  const selection = await loadMerchantSelection(accessToken, requested);
  const { tenantId } = selection;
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
        <MerchantPicker selection={selection} />
        {tenantId ? <SegmentsConsole key={tenantId} tenantId={tenantId} /> : null}
      </div>
    </BusinessAppShell>
  );
}
