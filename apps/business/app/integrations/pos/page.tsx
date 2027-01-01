import { BusinessAppShell } from '../../components/business-app-shell';
import { PageHeader } from '../../components/page-header';
import { PosIntegrationConsole } from './pos-integration-console';

export default function PosIntegrationPage() {
  return (
    <BusinessAppShell>
      <div className="business-screen">
        <PageHeader
          eyebrow="Plateforme"
          title="Logiciel de caisse"
          description="Relie un logiciel de caisse existant pour créditer tes clients automatiquement."
        />
        <PosIntegrationConsole />
      </div>
    </BusinessAppShell>
  );
}
