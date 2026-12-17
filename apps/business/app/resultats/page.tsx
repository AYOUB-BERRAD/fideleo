import { BusinessAppShell } from '../components/business-app-shell';
import { PageHeader } from '../components/page-header';
import { ResultsPanel } from './results-panel';

export default function ResultsPage() {
  return (
    <BusinessAppShell>
      <div className="business-screen">
        <PageHeader
          eyebrow="Fidélité"
          title="Résultats"
          description="Passages, clients actifs, retours et récompenses remises, mesurés sur la période choisie."
        />
        <ResultsPanel />
      </div>
    </BusinessAppShell>
  );
}
