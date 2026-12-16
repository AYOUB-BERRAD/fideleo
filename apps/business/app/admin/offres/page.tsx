import { BusinessAppShell } from '../../components/business-app-shell';
import { PageHeader } from '../../components/page-header';
import { PlansPanel } from '../console-panels';

export default function AdminPlansPage() {
  return (
    <BusinessAppShell variant="console">
      <div className="business-screen">
        <PageHeader
          eyebrow="Console"
          title="Offres et prix"
          description="Fixez le prix de chaque offre, l'essai gratuit et les remises semestrielle et annuelle. Un nouveau prix ne touche que les nouveaux abonnements."
        />
        <PlansPanel />
      </div>
    </BusinessAppShell>
  );
}
