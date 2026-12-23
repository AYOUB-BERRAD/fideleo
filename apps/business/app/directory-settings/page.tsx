import { withAuth } from '@workos-inc/authkit-nextjs';
import { BusinessAppShell } from '../components/business-app-shell';
import { loadMerchantSelection } from '../components/merchant-context';
import { MerchantPicker } from '../components/merchant-picker';
import { PageHeader } from '../components/page-header';
import { DirectorySettingsConsole } from './directory-settings-console';
export default async function DirectorySettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ tenantId?: string; storeId?: string }>;
}) {
  const { accessToken, user } = await withAuth({ ensureSignedIn: true }),
    { tenantId: requested = '', storeId } = await searchParams;
  const selection = await loadMerchantSelection(accessToken, requested, {
    roles: ['OWNER'],
  });
  const { tenantId } = selection;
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
        <MerchantPicker
          selection={selection}
          emptyMessage="Seul le propriétaire du commerce peut gérer sa publication."
        />
        {tenantId ? (
          <DirectorySettingsConsole key={tenantId} tenantId={tenantId} initialStoreId={storeId} />
        ) : null}
      </div>
    </BusinessAppShell>
  );
}
