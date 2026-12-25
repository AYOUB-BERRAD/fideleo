import { BusinessAppShell } from '../components/business-app-shell';
import { PageHeader } from '../components/page-header';
import { StoreHoursPanel } from './store-hours-panel';

export default function StoreHoursPage() {
  return (
    <BusinessAppShell>
      <div className="business-screen">
        <PageHeader
          eyebrow="Mon commerce"
          title="Horaires"
          description="Les heures d'ouverture de chaque magasin, affichées dans l'annuaire public."
        />
        <StoreHoursPanel />
      </div>
    </BusinessAppShell>
  );
}
