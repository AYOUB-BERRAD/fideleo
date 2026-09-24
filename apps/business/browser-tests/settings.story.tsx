import { BusinessSettings } from '../app/settings/settings-panel';
import type { OperationContext } from '../app/operations/operations-console';

declare global {
  interface Window {
    settingsAccess?: 'ACTIVE' | 'REVOKED';
  }
}

const context: OperationContext = {
  tenantId: '10000000-0000-4000-8000-000000000001',
  tenantName: 'Maison A',
  staffMembershipId: '40000000-0000-4000-8000-000000000001',
  role: 'CASHIER',
  stores: [
    {
      storeId: '20000000-0000-4000-8000-000000000001',
      storeName: 'Centre',
      canResolveQr: true,
      canEarn: true,
      canFulfill: true,
    },
  ],
};

export function SettingsStory() {
  window.settingsAccess ??= 'ACTIVE';
  return (
    <div>
      <nav aria-label="Navigation Business de test">
        <a href="/">Accueil Business</a>
        <a href="/settings">Paramètres</a>
      </nav>
      <BusinessSettings
        transport={{
          contexts: async () => ({
            contexts: window.settingsAccess === 'ACTIVE' ? [context] : [],
          }),
        }}
        revalidationMs={20}
      />
      <a href="/">Retour à l’accueil Business</a>
    </div>
  );
}
