import { BusinessAppShell } from '../components/business-app-shell';
import { PageHeader } from '../components/page-header';
import { OverviewPanel } from './console-panels';

export default function AdminOverviewPage() {
  return (
    <BusinessAppShell variant="console">
      <div className="business-screen">
        <PageHeader
          eyebrow="Console"
          title="Vue d'ensemble"
          description="Le réseau Fideleoo en un coup d'œil : commerces, abonnements et activité des 30 derniers jours."
        />
        <OverviewPanel />
      </div>
    </BusinessAppShell>
  );
}
