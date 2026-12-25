import { expect, test } from '@playwright/experimental-ct-react';
import {
  ActivityRetryStory,
  CameraDeniedStory,
  CameraDoubleStartStory,
  CameraSuccessStory,
  CutOffStory,
  FulfillmentRetryStory,
  InvalidQrStory,
  OfflineStory,
  RevocationStory,
  RewardReachedStory,
  SelectionStory,
  WalletCounterStory,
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
  await expect(component.getByText('Client identifié. Fidélité active.')).toBeVisible();
  const visit = component.getByRole('button', { name: 'Enregistrer une visite' });
  await visit.evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });
  await expect(
    component.getByText('Résultat incertain. Réessayez avec la même opération.'),
  ).toBeVisible();
  expect(await page.evaluate(() => window.operationKeys)).toHaveLength(1);
  await component.getByRole('button', { name: 'Enregistrer une visite' }).click();
  await expect(component.getByText('Ajouté : 1 passage(s) · Total : 12')).toBeVisible();
  const keys = await page.evaluate(() => window.operationKeys!);
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
  const inputs = await page.evaluate(() => window.activityInputs!);
  expect(inputs).toHaveLength(2);
  expect(inputs[1]).toEqual(inputs[0]);
  expect(inputs[0]).toMatchObject({
    tenantId: '10000000-0000-4000-8000-000000000001',
    storeId: '20000000-0000-4000-8000-000000000001',
    membershipId: '30000000-0000-4000-8000-000000000001',
    occurredAt: '2026-09-24T14:15:16.123Z',
  });
});

test('a superseded camera start cannot overwrite the current session', async ({ mount, page }) => {
  const component = await mount(<CameraDoubleStartStory />);
  const start = component.getByRole('button', { name: 'Scanner le QR client' });
  await start.click();
  await start.click();
  await page.waitForFunction(() => window.cameraStartResolvers?.length === 2);

  await page.evaluate(() => window.cameraStartResolvers?.[1]?.());
  await expect(component.getByRole('button', { name: 'Arrêter la caméra' })).toBeVisible();
  await page.evaluate(() => window.cameraStartResolvers?.[0]?.());
  await expect(component.getByRole('button', { name: 'Arrêter la caméra' })).toBeVisible();

  const stops = await page.evaluate(() => window.cameraSessionStops!);
  expect(stops[0]).toBeGreaterThanOrEqual(1);
  expect(stops[1]).toBe(0);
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
  await expect(component.getByText('Récompense remise.')).toBeVisible();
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
  await expect(component.getByText('Caisse indisponible')).toBeVisible();
  await expect(component.getByRole('button', { name: 'Scanner le QR client' })).toHaveCount(0);

  await page.evaluate(() => {
    window.operationAccess = 'ACTIVE';
  });
  await component.getByLabel('Enseigne').selectOption('10000000-0000-4000-8000-000000000001');
  await expect(component.getByText(/Enseigne : Maison A/u)).toBeVisible();
  await page.evaluate(() => {
    window.operationAccess = 'OTHER_STORE';
  });
  await expect(component.getByText('Votre accès à ce magasin a été retiré.')).toBeVisible();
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

test('a Wallet card reading lets the cashier hand over the reward with the 4-digit code', async ({
  mount,
  page,
}) => {
  const component = await mount(<WalletCounterStory />);
  await component.getByLabel('Code sécurisé du client').fill('FDC1-AAAAAAAAAAAAAAAAAAAAAAAAAA');
  await component.getByRole('button', { name: 'Identifier le client' }).click();
  const code = component.getByLabel('Code de retrait');
  await code.fill('12a9');
  await expect(code).toHaveValue('129');
  await expect(component.getByRole('button', { name: 'Remettre la récompense' })).toBeDisabled();
  await code.fill('1299');
  await component.getByRole('button', { name: 'Remettre la récompense' }).click();
  await expect(component.getByText('Code de retrait incorrect.', { exact: false })).toBeVisible();
  await code.fill('0427');
  await component.getByRole('button', { name: 'Remettre la récompense' }).click();
  await expect(
    component.getByText('Café offert : récompense remise, carte mise à jour.'),
  ).toBeVisible();
  await expect(component.getByLabel('Code de retrait')).toHaveCount(0);
  const inputs = await page.evaluate(() => window.counterInputs ?? []);
  expect(inputs.map((input) => input.withdrawalCode)).toEqual(['1299', '0427']);
  expect(new Set(inputs.map((input) => input.resolutionId))).toEqual(
    new Set(['50000000-0000-4000-8000-000000000009']),
  );
  // Un refus certain ouvre une nouvelle opération idempotente.
  expect(inputs[0]!.operationKey).not.toBe(inputs[1]!.operationKey);
});

test('announces the reward reached by the visit and hands it over without a second scan', async ({
  mount,
  page,
}) => {
  const component = await mount(<RewardReachedStory />);
  await component.getByLabel('Code sécurisé du client').fill('FDC1-AAAAAAAAAAAAAAAAAAAAAAAAAA');
  await component.getByRole('button', { name: 'Identifier le client' }).click();
  await component.getByRole('button', { name: 'Enregistrer une visite' }).click();
  await expect(component.getByText('Récompense prête', { exact: true })).toBeVisible();
  // La lecture reste ouverte pour le retrait seulement : pas de second passage possible.
  await expect(component.getByRole('button', { name: 'Enregistrer une visite' })).toHaveCount(0);
  await component.getByLabel('Code de retrait').fill('0427');
  await component.getByRole('button', { name: 'Remettre la récompense' }).click();
  await expect(
    component.getByText('Café offert : récompense remise, carte mise à jour.'),
  ).toBeVisible();
  await expect(component.getByText('Récompense prête', { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => window.activityInputs?.length)).toBe(1);
});

test('hors ligne : garde les passages carte Wallet et les envoie au retour du réseau', async ({
  mount,
  page,
}) => {
  const card = `FDC1-${'A'.repeat(26)}`;
  const revoked = `FDC1-${'B'.repeat(26)}`;
  const component = await mount(<OfflineStory />);
  await expect(component.getByRole('status').first()).toContainText('Magasin : Centre');
  await page.evaluate(() => {
    window.networkDown = true;
  });

  const field = component.getByLabel('Code sécurisé du client');
  await field.fill('qr-application-123');
  await component.getByRole('button', { name: 'Identifier le client' }).click();
  await expect(
    component.getByText('seule la carte Wallet du client', { exact: false }),
  ).toBeVisible();
  await expect(component.getByRole('button', { name: 'Garder le passage hors ligne' })).toHaveCount(
    0,
  );

  for (const code of [card, revoked]) {
    await field.fill(code);
    await component.getByRole('button', { name: 'Identifier le client' }).click();
    await component.getByRole('button', { name: 'Garder le passage hors ligne' }).click();
    await expect(component.getByText('Passage gardé.', { exact: false })).toBeVisible();
  }
  await field.fill(card);
  await component.getByRole('button', { name: 'Identifier le client' }).click();
  await component.getByRole('button', { name: 'Garder le passage hors ligne' }).click();
  await expect(component.getByText('déjà un passage gardé', { exact: false })).toBeVisible();
  await expect(component.getByText('2 passages en attente d’envoi.')).toBeVisible();
  expect(await page.evaluate(() => window.activityInputs?.length)).toBe(0);
  if (process.env.FIDELEO_SCREENSHOTS)
    await page.screenshot({
      path: `${process.env.FIDELEO_SCREENSHOTS}/caisse-hors-ligne.png`,
      fullPage: true,
    });

  await page.evaluate(() => {
    window.networkDown = false;
    window.dispatchEvent(new Event('online'));
  });
  await expect(component.getByText('1 passage hors ligne envoyé', { exact: false })).toBeVisible();
  await expect(component.getByText('Carte …BBBB', { exact: false })).toContainText('révoquée');
  const inputs = await page.evaluate(() => window.activityInputs ?? []);
  expect(inputs).toHaveLength(1);
  expect(inputs[0]!.occurredAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  expect(
    await page.evaluate(() => localStorage.getItem('fideleo.operations.offline-visits.v1')),
  ).toContain('FAILED');
  await component.getByRole('button', { name: 'Effacer les passages refusés' }).click();
  await expect(component.getByText('Aucun passage en attente d’envoi.')).toBeVisible();
  expect(
    await page.evaluate(() => localStorage.getItem('fideleo.operations.offline-visits.v1')),
  ).toBeNull();
});

test('caisse coupée : un message clair remplace « Vérification… » (FID-98)', async ({ mount }) => {
  const component = await mount(<CutOffStory />);
  await expect(
    component.getByText('Cette caisse a été coupée ou la session a expiré.', { exact: false }),
  ).toBeVisible();
});

test('réseau revenu sans passage gardé : le bandeau hors ligne disparaît (FID-98)', async ({
  mount,
  page,
}) => {
  const component = await mount(<OfflineStory />);
  await expect(component.getByRole('status').first()).toContainText('Magasin : Centre');
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await expect(component.getByText('Passages hors ligne', { exact: false })).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(component.getByText('Passages hors ligne', { exact: false })).toHaveCount(0);
});
