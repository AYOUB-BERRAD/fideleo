import { BusinessAppShell } from '../components/business-app-shell';
import { PageHeader } from '../components/page-header';
import { MerchantMessagesPanel } from './messages-panel';

export default function MerchantMessagesPage() {
  return (
    <BusinessAppShell>
      <div className="business-screen">
        <PageHeader
          eyebrow="Fidélité"
          title="Message aux clients"
          description="Un message court sur la carte Wallet de vos clients (offre du jour, événement), une fois par semaine au plus."
        />
        <MerchantMessagesPanel />
      </div>
    </BusinessAppShell>
  );
}
