import { BusinessAppShell } from '../../components/business-app-shell';
import { PageHeader } from '../../components/page-header';
import { PosIntegrationConsole } from './pos-integration-console';

export default function PosIntegrationPage() {
  return (
    <BusinessAppShell>
      <div className="business-screen">
        <PageHeader
          eyebrow="Plateforme"
          title="Intégrations POS"
          description="Gérez les connexions existantes, les mappings explicites et les diagnostics sans exposer de secret."
        />
        <PosIntegrationConsole />
      </div>
    </BusinessAppShell>
  );
}
