import { withAuth } from '@workos-inc/authkit-nextjs';
import { BusinessAppShell } from './components/business-app-shell';
import { BusinessHome } from './components/business-home';
import { loadMerchantSelection } from './components/merchant-context';

export default async function Page() {
  const { accessToken, user } = await withAuth({ ensureSignedIn: true });
  // Liste illisible (null) : on garde l'accueil normal ; seule une liste vide mène à l'inscription.
  const { merchants } = await loadMerchantSelection(accessToken, '');
  const shellUser = {
    firstName: user.firstName ?? null,
    lastName: user.lastName ?? null,
    email: user.email,
  };
  return (
    <BusinessAppShell user={shellUser}>
      <BusinessHome user={shellUser} hasBusiness={merchants?.length !== 0} />
    </BusinessAppShell>
  );
}
