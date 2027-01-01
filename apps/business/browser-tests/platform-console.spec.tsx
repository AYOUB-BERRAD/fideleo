import { expect, test } from '@playwright/experimental-ct-react';
import type {
  MerchantSubscriptionResponse,
  PlatformCatalogResponse,
  PlatformMerchantsResponse,
  PlatformOverviewResponse,
} from '@fideleo/contracts';
import { PlatformConsoleStory } from './platform-console.story';

const at = '2026-12-16T10:00:00.000Z';
const atlas = '11111111-1111-4111-8111-111111111111';
const riad = '33333333-3333-4333-8333-333333333333';
const commerce = '0b7a3c2e-83f1-4d6a-9a51-6f0c2d8e1a02';
const overview: PlatformOverviewResponse = {
  merchants: 3,
  newMerchantsLast30Days: 2,
  byStatus: { TRIAL: 1, ACTIVE: 1, PAST_DUE: 1, SUSPENDED: 0, CANCELLED: 0 },
  monthlyRecurringMad: 199,
  activeMembers: 412,
  acceptedActivitiesLast30Days: 1280,
  rewardGrantsLast30Days: 96,
};
const merchants: PlatformMerchantsResponse = {
  items: [
    {
      tenantId: atlas,
      tenantName: 'Café Atlas',
      tenantStatus: 'ACTIVE',
      createdAt: at,
      activity: 'CAFE',
      city: 'Essaouira',
      planCode: 'commerce',
      planName: 'Commerce',
      billingPeriod: 'MONTHLY',
      priceMad: 199,
      status: 'ACTIVE',
      trialEndsAt: null,
      paidUntil: '2027-01-16T10:00:00.000Z',
      activeMembers: 280,
      lastActivityAt: at,
    },
    {
      tenantId: riad,
      tenantName: 'Barbier du Riad',
      tenantStatus: 'ACTIVE',
      createdAt: at,
      activity: 'BARBER',
      city: 'Marrakech',
      planCode: 'commerce',
      planName: 'Commerce',
      billingPeriod: 'ANNUAL',
      priceMad: 1910,
      status: 'PAST_DUE',
      trialEndsAt: null,
      paidUntil: '2026-12-01T00:00:00.000Z',
      activeMembers: 132,
      lastActivityAt: at,
    },
    {
      tenantId: '44444444-4444-4444-8444-444444444444',
      tenantName: 'Pressing Mogador',
      tenantStatus: 'ACTIVE',
      createdAt: at,
      activity: 'DRY_CLEANING',
      city: 'Essaouira',
      planCode: null,
      planName: null,
      billingPeriod: null,
      priceMad: null,
      status: 'TRIAL',
      trialEndsAt: null,
      paidUntil: null,
      activeMembers: 0,
      lastActivityAt: null,
    },
  ],
};
const catalog: PlatformCatalogResponse = {
  plans: [
    {
      id: '0b7a3c2e-83f1-4d6a-9a51-6f0c2d8e1a01',
      code: 'decouverte',
      name: 'Découverte',
      monthlyPriceMad: 0,
      maxCustomers: null,
      maxStores: 1,
      features: ['1 carte de fidélité', 'Caisse sur téléphone'],
      status: 'PUBLISHED',
      version: 1,
      updatedAt: at,
    },
    {
      id: commerce,
      code: 'commerce',
      name: 'Commerce',
      monthlyPriceMad: 199,
      maxCustomers: null,
      maxStores: 1,
      features: ['Clients illimités', 'Toutes les fonctions', 'Prix par point de vente'],
      status: 'PUBLISHED',
      version: 2,
      updatedAt: at,
    },
    {
      id: '0b7a3c2e-83f1-4d6a-9a51-6f0c2d8e1a03',
      code: 'reseau',
      name: 'Réseau',
      monthlyPriceMad: null,
      maxCustomers: null,
      maxStores: null,
      features: ['Tout Commerce', 'Plusieurs points de vente', 'Accès multi-caisses'],
      status: 'DRAFT',
      version: 1,
      updatedAt: at,
    },
  ],
  settings: {
    trialDays: 30,
    semiannualDiscountPercent: 10,
    annualDiscountPercent: 20,
    postTrialPlanId: '0b7a3c2e-83f1-4d6a-9a51-6f0c2d8e1a01',
    version: 2,
    updatedAt: at,
  },
};
const subscription: MerchantSubscriptionResponse = {
  tenantId: riad,
  subscription: {
    planId: commerce,
    billingPeriod: 'ANNUAL',
    priceMad: 1910,
    status: 'ACTIVE',
    trialEndsAt: null,
    paidUntil: '2026-12-01T00:00:00.000Z',
    version: 3,
  },
  status: 'PAST_DUE',
  trialEndsAt: null,
  payments: [
    {
      id: '55555555-5555-4555-8555-555555555555',
      amountMad: 1910,
      method: 'VIREMENT',
      reference: 'VIR-2025-118',
      receivedAt: '2025-12-01T00:00:00.000Z',
      coveredUntil: '2026-12-01T00:00:00.000Z',
      recordedAt: '2025-12-01T09:00:00.000Z',
      cancelledAt: null,
    },
  ],
};

interface MockRoute {
  request(): { url(): string; method(): string; postDataJSON(): unknown };
  fulfill(options: { status: number; json: unknown }): Promise<void>;
}

interface Page {
  route(url: string, handler: (route: MockRoute) => Promise<void>): Promise<unknown>;
}

async function mockApi(
  page: Page,
  requests: Array<{ method: string; url: string; body: unknown }>,
) {
  await page.route('**/admin/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/admin/api/', '');
    requests.push({ method: request.method(), url: path, body: request.postDataJSON() });
    const body =
      path === 'overview'
        ? overview
        : path === 'merchants'
          ? merchants
          : path === 'catalog'
            ? catalog
            : path.startsWith('merchants/')
              ? subscription
              : path === 'plans/' + commerce || path === 'settings'
                ? catalog.plans[1]
                : null;
    await route.fulfill({ status: body ? 200 : 404, json: body ?? { detail: 'Introuvable.' } });
  });
}

test('vue d’ensemble : indicateurs et commerces à relancer', async ({ mount, page }) => {
  await mockApi(page, []);
  const component = await mount(<PlatformConsoleStory screen="overview" />);
  await expect(component.getByText('Revenu mensuel')).toBeVisible();
  await expect(component.getByText('199 MAD', { exact: false }).first()).toBeVisible();
  await expect(component.getByText('Barbier du Riad')).toBeVisible();
  await expect(component.getByRole('link', { name: 'Offres et prix' })).toBeVisible();
  if (process.env.FIDELEO_SCREENSHOTS)
    await page.screenshot({
      path: `${process.env.FIDELEO_SCREENSHOTS}/admin-vue-ensemble.png`,
      fullPage: true,
    });
});

test('vue d’ensemble : commerces à activer avec relance WhatsApp', async ({ mount, page }) => {
  await mockApi(page, []);
  const component = await mount(<PlatformConsoleStory screen="overview" />);
  const section = component.getByRole('region', { name: 'Commerces à activer' });
  await expect(section.getByText('Pressing Mogador')).toBeVisible();
  await expect(section.getByText('Aucun client · inscrit le', { exact: false })).toBeVisible();
  await expect(section.getByText('Café Atlas')).toHaveCount(0);
  const relaunch = section.getByRole('link', { name: 'Relancer sur WhatsApp' });
  await expect(relaunch).toHaveAttribute('href', /^https:\/\/wa\.me\/\?text=/);
  await expect(relaunch).toHaveAttribute('target', '_blank');
  expect(decodeURIComponent((await relaunch.getAttribute('href')) ?? '')).toContain('Affiches QR');
});

test('commerces : colonne et filtre « à activer »', async ({ mount, page }) => {
  await mockApi(page, []);
  const component = await mount(<PlatformConsoleStory screen="merchants" />);
  await expect(component.getByRole('columnheader', { name: 'Activation' })).toBeVisible();
  await component.getByLabel('À activer seulement').check();
  await expect(component.getByRole('button', { name: 'Pressing Mogador' })).toBeVisible();
  await expect(component.getByRole('button', { name: 'Café Atlas' })).toHaveCount(0);
});

test('commerces : ouvrir un abonnement et enregistrer un règlement', async ({ mount, page }) => {
  const requests: Array<{ method: string; url: string; body: unknown }> = [];
  await mockApi(page, requests);
  const component = await mount(<PlatformConsoleStory screen="merchants" />);
  await component.getByRole('button', { name: 'Barbier du Riad' }).click();
  const editor = component.getByRole('complementary', { name: 'Abonnement de Barbier du Riad' });
  await expect(editor.getByText('VIR-2025-118', { exact: false })).toBeVisible();
  await editor.getByLabel('Référence').fill('VIR-2026-201');
  if (process.env.FIDELEO_SCREENSHOTS)
    await page.screenshot({
      path: `${process.env.FIDELEO_SCREENSHOTS}/admin-commerces.png`,
      fullPage: true,
    });
  await editor.getByRole('button', { name: 'Enregistrer le règlement' }).click();
  await expect(editor.getByText('Règlement enregistré', { exact: false })).toBeVisible();
  const payment = requests.find(
    (entry) => entry.method === 'POST' && entry.url.endsWith('/payments'),
  );
  expect(payment?.url).toBe(`merchants/${riad}/payments`);
  expect(payment?.body).toMatchObject({
    amountMad: 1910,
    method: 'VIREMENT',
    reference: 'VIR-2026-201',
  });

  await component.getByLabel('Statut').first().selectOption('TRIAL');
  await expect(component.getByRole('button', { name: 'Barbier du Riad' })).toHaveCount(0);
});

test('offres : un prix vide reste « à fixer » et la version part avec la modification', async ({
  mount,
  page,
}) => {
  const requests: Array<{ method: string; url: string; body: unknown }> = [];
  await mockApi(page, requests);
  const component = await mount(<PlatformConsoleStory screen="plans" />);
  await expect(component.getByText('À fixer').first()).toBeVisible();
  if (process.env.FIDELEO_SCREENSHOTS)
    await page.screenshot({
      path: `${process.env.FIDELEO_SCREENSHOTS}/admin-offres.png`,
      fullPage: true,
    });
  const commerceForm = component.locator('form.console-plan').nth(1);
  await commerceForm.getByLabel('Prix mensuel (MAD)').fill('249');
  await commerceForm.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(component.getByText('Offre « Commerce » enregistrée.')).toBeVisible();
  const update = requests.find((entry) => entry.method === 'PUT');
  expect(update).toMatchObject({
    url: `plans/${commerce}`,
    body: { monthlyPriceMad: 249, expectedVersion: 2, status: 'PUBLISHED' },
  });
});

test('console : retour possible vers son propre commerce (FID-101)', async ({ mount, page }) => {
  await mockApi(page, []);
  const component = await mount(<PlatformConsoleStory screen="overview" />);
  await expect(
    component
      .getByRole('navigation', { name: 'Navigation principale' })
      .getByRole('link', { name: 'Mon espace commerçant' }),
  ).toHaveAttribute('href', '/');
});
