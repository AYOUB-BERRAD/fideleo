import { BusinessAppShell } from '../components/business-app-shell';
import { PageHeader } from '../components/page-header';
import { RemindersPanel } from './reminders-panel';

export default function RemindersPage() {
  return (
    <BusinessAppShell>
      <div className="business-screen">
        <PageHeader
          eyebrow="Fidélité"
          title="Relances"
          description="Messages envoyés automatiquement sur la carte Wallet de vos clients : bienvenue, récompense prête et client absent."
        />
        <RemindersPanel />
      </div>
    </BusinessAppShell>
  );
}
