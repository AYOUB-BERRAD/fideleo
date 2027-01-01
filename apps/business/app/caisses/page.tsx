import { BusinessAppShell } from '../components/business-app-shell';
import { PageHeader } from '../components/page-header';
import { TerminalsPanel } from './terminals-panel';

export default function TerminalsPage() {
  return (
    <BusinessAppShell>
      <div className="business-screen">
        <PageHeader
          eyebrow="Équipe"
          title="Caisses"
          description="Ouvre une caisse sur la tablette du comptoir avec un lien ou un code, sans compte pour l'employé. Tu peux la couper à tout moment."
        />
        <TerminalsPanel />
      </div>
    </BusinessAppShell>
  );
}
