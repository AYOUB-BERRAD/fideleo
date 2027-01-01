import { withAuth } from '@workos-inc/authkit-nextjs';
import Link from 'next/link';
import { isPlatformOperator } from './_lib/platform-operator';
import { BusinessAppShell } from './components/business-app-shell';
import { BusinessHome } from './components/business-home';
import { loadMerchantSelection } from './components/merchant-context';

export default async function Page() {
  const { accessToken, user } = await withAuth({ ensureSignedIn: true });
  // Liste illisible (null) : on garde l'accueil normal ; seule une liste vide mène à l'inscription.
  const [{ merchants }, operator] = await Promise.all([
    loadMerchantSelection(accessToken, ''),
    isPlatformOperator(accessToken),
  ]);
  const shellUser = {
    firstName: user.firstName ?? null,
    lastName: user.lastName ?? null,
    email: user.email,
  };
  return (
    <BusinessAppShell user={shellUser}>
      {operator && (
        <Link className="app-shell__space-link" href="/admin">
          Ouvrir la console Fideleoo
        </Link>
      )}
      <BusinessHome user={shellUser} hasBusiness={merchants?.length !== 0} />
    </BusinessAppShell>
  );
}
