import { MerchantsPanel, OverviewPanel, PlansPanel } from '../app/admin/console-panels';
import { BusinessAppShellView } from '../app/components/business-app-shell-client';
import { PageHeader } from '../app/components/page-header';

const user = { firstName: 'Ayoub', lastName: null, email: 'ayoub@example.test' };

// Date fixe des tests : les fiches de test datent du 16/12/2026.
const now = () => new Date('2026-12-20T10:00:00.000Z');

export function PlatformConsoleStory({ screen }: { screen: 'overview' | 'merchants' | 'plans' }) {
  const pathname =
    screen === 'overview'
      ? '/admin'
      : screen === 'merchants'
        ? '/admin/commerces'
        : '/admin/offres';
  return (
    <BusinessAppShellView
      user={user}
      logout={() => undefined}
      pathname={pathname}
      variant="console"
    >
      <div className="business-screen">
        {screen === 'overview' ? (
          <>
            <PageHeader
              eyebrow="Console"
              title="Vue d'ensemble"
              description="Le réseau Fideleo en un coup d'œil : commerces, abonnements et activité des 30 derniers jours."
            />
            <OverviewPanel now={now} />
          </>
        ) : screen === 'merchants' ? (
          <>
            <PageHeader
              eyebrow="Console"
              title="Commerces et abonnements"
              description="Choisissez l'offre d'un commerce et enregistrez les règlements reçus par virement ou en espèces. Fideleo n'encaisse rien."
            />
            <MerchantsPanel now={now} />
          </>
        ) : (
          <>
            <PageHeader
              eyebrow="Console"
              title="Offres et prix"
              description="Fixez le prix de chaque offre, l'essai gratuit et les remises semestrielle et annuelle. Un nouveau prix ne touche que les nouveaux abonnements."
            />
            <PlansPanel />
          </>
        )}
      </div>
    </BusinessAppShellView>
  );
}
