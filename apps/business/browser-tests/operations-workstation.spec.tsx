import { expect, test } from '@playwright/experimental-ct-react';
import {
  ActivityRetryStory,
  CameraDeniedStory,
  CameraSuccessStory,
  FulfillmentRetryStory,
  InvalidQrStory,
  RevocationStory,
  SelectionStory,
} from './operations.story';

const tenantB = '10000000-0000-4000-8000-000000000002';
const storeB = '20000000-0000-4000-8000-000000000002';

test.beforeEach(async ({ page }) => {
  await page.evaluate(() => localStorage.clear());
});

test('selects and persists the tenant/store context without treating it as authorization', async ({
  mount,
}) => {
  const first = await mount(<SelectionStory />);
  await first.getByLabel('Enseigne').selectOption(tenantB);
  await expect(first.getByRole('status')).toContainText('Enseigne : Maison B');
  await first.unmount();

  const restored = await mount(<SelectionStory />);
  await expect(restored.getByLabel('Enseigne')).toHaveValue(tenantB);
  await expect(restored.getByLabel('Magasin')).toHaveValue(storeB);
});

test('camera denial keeps the manual secure-code path usable', async ({ mount, page }) => {
  const component = await mount(<CameraDeniedStory />);
  await component.getByRole('button', { name: 'Scanner le QR client' }).click();
  await expect(
    component.getByText('Accès caméra refusé. Collez le code sécurisé ci-dessous.'),
  ).toBeVisible();
  await component.getByLabel('Code sécurisé du client').fill('opaque-customer-token');
  await component.getByRole('button', { name: 'Identifier le client' }).click();
  await expect(
    component.getByText('Le client doit rejoindre cette enseigne depuis son application.'),
  ).toBeVisible();
  expect(await page.evaluate(() => window.resolvedToken)).toBe('opaque-customer-token');
});

test('camera scan resolves the opaque token locally and stops capture after success', async ({
  mount,
  page,
}) => {
  const component = await mount(<CameraSuccessStory />);
  await component.getByRole('button', { name: 'Scanner le QR client' }).click();
  await expect(component.getByText('Client identifié. Fidélité active.')).toBeVisible();
  expect(await page.evaluate(() => window.cameraStops)).toBeGreaterThan(0);
});

test('double click records one visit and a lost response retries the same durable intention', async ({
  mount,
  page,
}) => {
  const component = await mount(<ActivityRetryStory />);
  await component.getByLabel('Code sécurisé du client').fill('opaque-customer-token');
  await component.getByRole('button', { name: 'Identifier le client' }).click();
  const visit = component.getByRole('button', { name: 'Enregistrer une visite' });
  await visit.evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });
  await expect(
    component.getByText('Résultat incertain. Réessayez avec la même opération.'),
  ).toBeVisible();
  expect(await page.evaluate(() => window.operationKeys)).toHaveLength(1);
  await visit.click();
  await expect(component.getByText('Gain : 1 visites · Solde serveur : 12')).toBeVisible();
  const keys = await page.evaluate(() => window.operationKeys!);
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
});

test('fulfillment keeps its operation key after an uncertain response and confirms only server truth', async ({
  mount,
  page,
}) => {
  const component = await mount(<FulfillmentRetryStory />);
  await component.getByLabel('Code de remise').fill('0123456789abcdefghijklmnopqrstuv');
  await component.getByRole('button', { name: 'Valider la remise' }).click();
  await expect(
    component.getByText('Validation incertaine. Réessayez avec le même code.'),
  ).toBeVisible();
  await component.getByRole('button', { name: 'Valider la remise' }).click();
  await expect(component.getByText('Avantage validé par le serveur.')).toBeVisible();
  const keys = await page.evaluate(() => window.operationKeys!);
  expect(keys[1]).toBe(keys[0]);
});

test('automatic revalidation removes revoked access and a removed store scope without reload', async ({
  mount,
  page,
}) => {
  const component = await mount(<RevocationStory />);
  await expect(component.getByText(/Enseigne : Maison A/u)).toBeVisible();
  await page.evaluate(() => {
    window.operationAccess = 'REVOKED';
  });
  await expect(component.getByText('Accès opérations indisponible')).toBeVisible();
  await expect(component.getByRole('button', { name: 'Scanner le QR client' })).toHaveCount(0);

  await page.evaluate(() => {
    window.operationAccess = 'ACTIVE';
  });
  await component.getByLabel('Enseigne').selectOption('10000000-0000-4000-8000-000000000001');
  await expect(component.getByText(/Enseigne : Maison A/u)).toBeVisible();
  await page.evaluate(() => {
    window.operationAccess = 'OTHER_STORE';
  });
  await expect(
    component.getByText('Votre accès à ce contexte magasin a été retiré.'),
  ).toBeVisible();
  await expect(component.getByRole('button', { name: 'Scanner le QR client' })).toHaveCount(0);
});

test('maps an invalid or consumed QR to one generic safe message', async ({ mount }) => {
  const component = await mount(<InvalidQrStory />);
  await component.getByLabel('Code sécurisé du client').fill('opaque-customer-token');
  await component.getByRole('button', { name: 'Identifier le client' }).click();
  await expect(
    component.getByText('Ce code n’est plus valide. Demandez au client de le renouveler.'),
  ).toBeVisible();
  await expect(component.getByText('hidden detail')).toHaveCount(0);
});
