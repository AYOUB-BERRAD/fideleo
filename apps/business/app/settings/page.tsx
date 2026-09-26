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
          description="Consultez votre contexte Business et les capacités réellement accordées par le serveur."
        />
        <BusinessSettings />
      </div>
    </BusinessAppShell>
  );
}
