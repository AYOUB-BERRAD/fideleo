import Link from 'next/link';
import { BusinessAppShell } from '../components/business-app-shell';
import { PageHeader } from '../components/page-header';
import { MerchantOnboardingWizard } from './wizard';

export default function OnboardingPage() {
  return (
    <BusinessAppShell>
      <div className="business-screen">
        <PageHeader
          eyebrow="Démarrage"
          title="Configurer mon enseigne"
          description="Un parcours en six étapes, sauvegardé côté serveur. Rien n’est publié sans votre confirmation."
          actions={
            <Link className="page-header__action" href="/">
              Reprendre plus tard
            </Link>
          }
        />
        <MerchantOnboardingWizard />
      </div>
    </BusinessAppShell>
  );
}
