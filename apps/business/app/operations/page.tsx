import { BusinessAppShell } from '../components/business-app-shell';
import { NoBusinessState } from '../components/no-business-state';
import { PageHeader } from '../components/page-header';
import { OperationsConsole } from './operations-console';

export default function OperationsPage() {
  return (
    <BusinessAppShell>
      <div className="business-screen">
        <PageHeader
          eyebrow="Au quotidien"
          title="Poste de caisse"
          description="Scanne la carte du client, enregistre son passage et remets sa récompense."
        />
        <OperationsConsole emptyState={<NoBusinessState />} />
      </div>
    </BusinessAppShell>
  );
}
