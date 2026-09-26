import { BusinessAppShellView } from '../app/components/business-app-shell-client';
import { BusinessHome } from '../app/components/business-home';

const user = {
  firstName: 'Mahir',
  lastName: 'Attar',
  email: 'mahir@example.test',
};

export function PremiumShellStory({ pathname = '/rewards' }: { pathname?: string }) {
  return (
    <BusinessAppShellView user={user} logout={() => undefined} pathname={pathname}>
      <h1>Contenu protégé</h1>
      <p>Le parcours métier reste accessible.</p>
    </BusinessAppShellView>
  );
}

export function PremiumHomeStory() {
  return <BusinessHome user={user} />;
}

export function PremiumBusinessHomeStory() {
  return (
    <BusinessAppShellView user={user} logout={() => undefined} pathname="/">
      <BusinessHome user={user} />
    </BusinessAppShellView>
  );
}
