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
          description="Scannez la carte du client, enregistrez son passage et remettez sa récompense."
        />
        <OperationsConsole emptyState={<NoBusinessState />} />
      </div>
    </BusinessAppShell>
  );
}
