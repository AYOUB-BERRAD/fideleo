import { expect, test } from '@playwright/experimental-ct-react';
import { PosIntegrationConsole } from '../app/integrations/pos/pos-integration-console';

test('B22 maps only opaque references and exposes waiting diagnostics without secrets', async ({
  mount,
  page,
}) => {
  const tenantId = '10000000-0000-4000-8000-000000000001';
  const connectionId = '30000000-0000-4000-8000-000000000001';
  const storeId = '20000000-0000-4000-8000-000000000001';
  const requests: string[] = [];
  await page.route('**/operations/api/contexts', async (route) =>
    route.fulfill({
      json: {
        contexts: [
          {
            tenantId,
            tenantName: 'Maison A',
            staffMembershipId: '40000000-0000-4000-8000-000000000001',
            role: 'OWNER',
            stores: [
              { storeId, storeName: 'Centre', canResolveQr: true, canEarn: true, canFulfill: true },
            ],
          },
        ],
      },
    }),
  );
  await page.route('**/integrations/pos/api?*', async (route) =>
    route.fulfill({
      json: {
        items: [
          {
            connectionId,
            providerKey: 'CONTRACT_SIMULATOR',
            name: 'Simulateur',
            status: 'ACTIVE',
            storeMappingCount: '0',
            memberMappingCount: '0',
            pendingCount: '1',
          },
        ],
      },
    }),
  );
  await page.route('**/integrations/pos/api/detail?*', async (route) =>
    route.fulfill({
      json: {
        mappings: [],
        diagnostics: [
          {
            inboxId: '50000000-0000-4000-8000-000000000001',
            eventType: 'SaleObserved',
            externalEventId: 'event-1',
            status: 'WAITING_MAPPING',
            reason: 'STORE_MAPPING_REQUIRED',
            externalStoreRef: 'pos-store',
            externalMemberRef: 'pos-member',
          },
        ],
      },
    }),
  );
  await page.route('**/integrations/pos/api/store-mapping', async (route) => {
    requests.push(route.request().postData() ?? '');
    await route.fulfill({
      json: { mappingId: '60000000-0000-4000-8000-000000000001', version: '1', outcome: 'CREATED' },
    });
  });
  const component = await mount(<PosIntegrationConsole />);
  await component.getByLabel('Enseigne').selectOption(tenantId);
  await component.getByLabel('Connexion POS').selectOption(connectionId);
  await expect(component.getByText(/STORE_MAPPING_REQUIRED/u)).toBeVisible();
  await component.getByLabel('Référence magasin externe').fill('pos-store');
  await component.getByLabel('Magasin Fideleo').selectOption(storeId);
  await component.getByRole('button', { name: 'Enregistrer le mapping magasin' }).click();
  expect(requests[0]).toContain('pos-store');
  await expect(component.getByText(/Aucun rapprochement par email/u)).toBeVisible();
  await expect(component.getByText(/secret/i)).toContainText('Aucun secret');
});
