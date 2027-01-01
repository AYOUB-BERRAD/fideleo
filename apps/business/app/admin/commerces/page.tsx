import { BusinessAppShell } from '../../components/business-app-shell';
import { PageHeader } from '../../components/page-header';
import { MerchantsPanel } from '../console-panels';

export default function AdminMerchantsPage() {
  return (
    <BusinessAppShell variant="console">
      <div className="business-screen">
        <PageHeader
          eyebrow="Console"
          title="Commerces et abonnements"
          description="Choisis l'offre d'un commerce et enregistre les règlements reçus par virement ou en espèces. Fideleoo n'encaisse rien."
        />
        <MerchantsPanel />
      </div>
    </BusinessAppShell>
  );
}
