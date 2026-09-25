import { withAuth } from '@workos-inc/authkit-nextjs';
import { BusinessAppShell } from './components/business-app-shell';
import { BusinessHome } from './components/business-home';

export default async function Page() {
  const { user } = await withAuth({ ensureSignedIn: true });
  const shellUser = {
    firstName: user.firstName ?? null,
    lastName: user.lastName ?? null,
    email: user.email,
  };
  return (
    <BusinessAppShell user={shellUser}>
      <BusinessHome user={shellUser} />
    </BusinessAppShell>
  );
}
