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
          description="Choisissez l'offre d'un commerce et enregistrez les règlements reçus par virement ou en espèces. Fideleo n'encaisse rien."
        />
        <MerchantsPanel />
      </div>
    </BusinessAppShell>
  );
}
