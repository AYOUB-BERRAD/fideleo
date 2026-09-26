import { BusinessAppShell } from '../components/business-app-shell';
import { PageHeader } from '../components/page-header';
import { OperationsConsole } from './operations-console';

export default function OperationsPage() {
  return (
    <BusinessAppShell>
      <div className="business-screen">
        <PageHeader
          eyebrow="Fidélité"
          title="Opérations magasin"
          description="Identifiez un client, enregistrez une visite ou validez une remise dans le contexte autorisé."
        />
        <OperationsConsole />
      </div>
    </BusinessAppShell>
  );
}
