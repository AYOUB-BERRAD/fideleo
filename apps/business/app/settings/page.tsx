import { BusinessAppShell } from '../components/business-app-shell';
import { PageHeader } from '../components/page-header';
import { BusinessSettings } from './settings-panel';

export default function SettingsPage() {
  return (
    <BusinessAppShell>
      <div className="business-screen">
        <PageHeader
          eyebrow="Plateforme"
          title="Paramètres et confidentialité"
          description="Ton magasin et ce que ton rôle permet de faire."
        />
        <BusinessSettings />
      </div>
    </BusinessAppShell>
  );
}
