import { withAuth } from '@workos-inc/authkit-nextjs';
import { headers } from 'next/headers';
import { loadPosterStores, posterOrigin, publishHref } from '../affiches/_lib/posters';
import { BusinessAppShell } from '../components/business-app-shell';
import { loadMerchantSelection } from '../components/merchant-context';
import { MerchantPicker } from '../components/merchant-picker';
import { PageHeader } from '../components/page-header';
import { joinUrl } from '../inscription/_lib/signup';
import { InvitationsPanel } from './invitations-panel';

export const dynamic = 'force-dynamic';

const apiUrl = process.env.FIDELEO_API_URL ?? 'http://127.0.0.1:3001/v1';

/** Import d'une liste de clients et invitations WhatsApp (FID-107, lot B5, ADR-025). */
export default async function InvitationsPage({
  searchParams,
}: {
  searchParams: Promise<{ tenantId?: string }>;
}) {
  const { accessToken } = await withAuth({ ensureSignedIn: true });
  const { tenantId: requested = '' } = await searchParams;
  const [selection, allStores, requestHeaders] = await Promise.all([
    loadMerchantSelection(accessToken, requested, { roles: ['OWNER', 'MANAGER'] }),
    loadPosterStores(apiUrl, accessToken).catch(() => []),
    headers(),
  ]);
  const { tenantId } = selection;
  const origin = posterOrigin(process.env.JOIN_PUBLIC_ORIGIN, requestHeaders);
  const stores = allStores.filter((store) => store.tenantId === tenantId);
  return (
    <BusinessAppShell>
      <div className="business-screen">
        <PageHeader
          eyebrow="Fidélité"
          title="Inviter mes clients"
          description="Importez votre liste de clients, puis invitez-les un par un depuis votre WhatsApp à prendre leur carte."
        />
        <MerchantPicker
          selection={selection}
          emptyMessage="Réservé au propriétaire et aux managers du commerce."
        />
        {tenantId ? (
          <InvitationsPanel
            key={tenantId}
            tenantId={tenantId}
            stores={stores.map((store) => ({
              storeId: store.storeId,
              storeName: store.storeName,
              merchantName: store.tenantName,
              joinUrl: store.published ? joinUrl(origin, store.storeId) : null,
              publishHref: publishHref(store),
            }))}
          />
        ) : null}
      </div>
    </BusinessAppShell>
  );
}
