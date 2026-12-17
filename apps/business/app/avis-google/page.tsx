import { BusinessAppShell } from '../components/business-app-shell';
import { PageHeader } from '../components/page-header';
import { ReviewLinkPanel } from './review-link-panel';

export default function GoogleReviewPage() {
  return (
    <BusinessAppShell>
      <div className="business-screen">
        <PageHeader
          eyebrow="Fidélité"
          title="Avis Google"
          description="Ajoutez le lien d'avis Google de chaque magasin. Vos clients le retrouvent sur leur carte Wallet après une visite."
        />
        <ReviewLinkPanel />
      </div>
    </BusinessAppShell>
  );
}
