import { expect, test } from '@playwright/experimental-ct-react';
import { PosIntegrationConsole } from '../app/integrations/pos/pos-integration-console';

test('B22 maps only opaque references and exposes waiting diagnostics without secrets', async ({
  mount,
  page,
}) => {
  const tenantId = '10000000-0000-4000-8000-000000000001';
  const connectionId = '30000000-0000-4000-8000-000000000001';
  const storeId = '20000000-0000-4000-8000-000000000001';
  const requests: Array<{ body: string; ifMatch: string | undefined }> = [];
  await page.route('**/caisses/api/contexts', async (route) =>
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
    requests.push({
      body: route.request().postData() ?? '',
      ifMatch: route.request().headers()['if-match'],
    });
    await route.fulfill({
      json: { mappingId: '60000000-0000-4000-8000-000000000001', version: '1', outcome: 'CREATED' },
    });
  });
  const component = await mount(<PosIntegrationConsole />);
  await component.getByLabel('Enseigne').selectOption(tenantId);
  await component.getByLabel('Logiciel de caisse').selectOption(connectionId);
  await expect(component.getByText(/STORE_MAPPING_REQUIRED/u)).toBeVisible();
  await component.getByLabel('Référence du magasin dans ton logiciel').fill('pos-store');
  await component.getByLabel('Magasin Fideleoo').selectOption(storeId);
  await component.getByRole('button', { name: 'Relier le magasin' }).click();
  await expect.poll(() => requests[0]?.body).toContain('pos-store');
  expect(requests[0]?.ifMatch).toBeUndefined();
  await expect(component.getByText(/Aucun rapprochement par email/u)).toBeVisible();
  await expect(component.getByText(/secret/i)).toContainText('Aucun secret');
});

test('B22 presents an honest empty state when a tenant has no POS connection', async ({
  mount,
  page,
}) => {
  const tenantId = '10000000-0000-4000-8000-000000000099';
  await page.route('**/caisses/api/contexts', async (route) =>
    route.fulfill({
      json: {
        contexts: [
          {
            tenantId,
            tenantName: 'Maison sans caisse',
            staffMembershipId: '40000000-0000-4000-8000-000000000099',
            role: 'OWNER',
            stores: [],
          },
        ],
      },
    }),
  );
  await page.route('**/integrations/pos/api?*', async (route) =>
    route.fulfill({ json: { items: [] } }),
  );

  const component = await mount(<PosIntegrationConsole />);
  await component.getByLabel('Enseigne').selectOption(tenantId);
  await expect(component.getByText('Aucun logiciel de caisse relié')).toBeVisible();
  await expect(component.getByLabel('Logiciel de caisse')).toHaveValue('');
});

test('B22 sends current versions for explicit Store and Member remaps and refreshes them', async ({
  mount,
  page,
}) => {
  const tenantId = '10000000-0000-4000-8000-000000000011';
  const connectionId = '30000000-0000-4000-8000-000000000011';
  const storeA = '20000000-0000-4000-8000-000000000011';
  const storeB = '20000000-0000-4000-8000-000000000012';
  const membershipA = '70000000-0000-4000-8000-000000000011';
  const membershipB = '70000000-0000-4000-8000-000000000012';
  let storeVersion = '3';
  let storeTarget = storeA;
  let memberVersion = '6';
  let memberTarget = membershipA;
  const storeRequests: Array<{ ifMatch: string | undefined; body: string }> = [];
  const memberRequests: Array<{ ifMatch: string | undefined; body: string }> = [];
  let detailLoads = 0;
  await page.route('**/caisses/api/contexts', async (route) =>
    route.fulfill({
      json: {
        contexts: [
          {
            tenantId,
            tenantName: 'Maison A',
            staffMembershipId: '40000000-0000-4000-8000-000000000011',
            role: 'OWNER',
            stores: [
              { storeId: storeA, storeName: 'Store A' },
              { storeId: storeB, storeName: 'Store B' },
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
            storeMappingCount: '1',
            memberMappingCount: '1',
            pendingCount: '2',
          },
        ],
      },
    }),
  );
  await page.route('**/integrations/pos/api/detail?*', async (route) => {
    detailLoads += 1;
    await route.fulfill({
      json: {
        mappings: [
          {
            kind: 'STORE',
            mappingId: '60000000-0000-4000-8000-000000000011',
            externalRef: 'pos-store',
            targetId: storeTarget,
            targetName: storeTarget === storeA ? 'Store A' : 'Store B',
            targetStatus: 'ACTIVE',
            version: storeVersion,
          },
          {
            kind: 'MEMBER',
            mappingId: '60000000-0000-4000-8000-000000000012',
            externalRef: 'pos-member',
            targetId: memberTarget,
            targetName: 'Membership',
            targetStatus: 'ACTIVE',
            version: memberVersion,
          },
        ],
        diagnostics: [],
      },
    });
  });
  await page.route('**/integrations/pos/api/store-mapping', async (route) => {
    storeRequests.push({
      ifMatch: route.request().headers()['if-match'],
      body: route.request().postData() ?? '',
    });
    storeTarget = JSON.parse(route.request().postData() ?? '{}').storeId;
    storeVersion = String(Number(storeVersion) + 1);
    await route.fulfill({
      json: {
        mappingId: '60000000-0000-4000-8000-000000000011',
        version: storeVersion,
        outcome: 'UPDATED',
      },
    });
  });
  await page.route('**/integrations/pos/api/member-mapping', async (route) => {
    memberRequests.push({
      ifMatch: route.request().headers()['if-match'],
      body: route.request().postData() ?? '',
    });
    memberTarget = JSON.parse(route.request().postData() ?? '{}').membershipId;
    memberVersion = String(Number(memberVersion) + 1);
    await route.fulfill({
      json: {
        mappingId: '60000000-0000-4000-8000-000000000012',
        version: memberVersion,
        outcome: 'UPDATED',
      },
    });
  });

  const component = await mount(<PosIntegrationConsole />);
  await component.getByLabel('Enseigne').selectOption(tenantId);
  await component.getByLabel('Logiciel de caisse').selectOption(connectionId);

  await component.getByLabel('Référence du magasin dans ton logiciel').fill('pos-store');
  await expect(component.getByText(/Actuel : Store A · Version : 3/u)).toBeVisible();
  await component.getByLabel('Magasin Fideleoo').selectOption(storeB);
  await component.getByRole('button', { name: 'Relier le magasin' }).click();
  await expect.poll(() => storeRequests.length).toBe(1);
  expect(storeRequests[0]).toMatchObject({ ifMatch: '"3"' });
  expect(storeRequests[0]?.body).toContain(storeB);
  await expect(component.getByText(/Actuel : Store B · Version : 4/u)).toBeVisible();

  await component.getByLabel('Magasin Fideleoo').selectOption(storeA);
  await component.getByRole('button', { name: 'Relier le magasin' }).click();
  await expect.poll(() => storeRequests.length).toBe(2);
  expect(storeRequests[1]).toMatchObject({ ifMatch: '"4"' });

  await component.getByLabel('Référence du client dans ton logiciel').fill('pos-member');
  await expect(component.getByText(/Actuel : Membership · Version : 6/u)).toBeVisible();
  await component.getByLabel('Identifiant du client dans Fideleoo').fill(membershipB);
  await component.getByRole('button', { name: 'Relier le client' }).click();
  await expect.poll(() => memberRequests.length).toBe(1);
  expect(memberRequests[0]).toMatchObject({ ifMatch: '"6"' });
  expect(memberRequests[0]?.body).toContain(membershipB);
  await expect(component.getByText(/Actuel : Membership · Version : 7/u)).toBeVisible();
  expect(detailLoads).toBeGreaterThanOrEqual(4);
});
