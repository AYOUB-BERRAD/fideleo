import { BusinessAppShell } from '../components/business-app-shell';
import { PageHeader } from '../components/page-header';
import { StoresPanel } from './stores-panel';

export default function StoresPage() {
  return (
    <BusinessAppShell>
      <div className="business-screen">
        <PageHeader
          eyebrow="Mon commerce"
          title="Magasins"
          description="Ajoutez un point de vente : vos clients gardent la même carte et la même récompense partout."
        />
        <StoresPanel />
      </div>
    </BusinessAppShell>
  );
}
