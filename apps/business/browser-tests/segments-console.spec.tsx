import { expect, test } from '@playwright/experimental-ct-react';
import type { SegmentCapabilities, SegmentPreview, Segment } from '@fideleo/contracts';
import { SegmentsConsoleStory } from './segments-console.story';
const id = '22222222-2222-4222-8222-222222222222',
  at = '2026-10-05T10:00:00.000Z';
const cap: SegmentCapabilities = {
  access: 'CRM',
  allStores: true,
  canFilterTenantFacts: true,
  stores: [{ id, name: 'Paris' }],
  tierDefinitions: [{ id, name: 'Or' }],
};
const definition = { version: 1 as const, storeIds: null, rules: [] };
const saved: Segment = {
  id,
  name: 'Clients réguliers',
  version: 1,
  definition,
  createdAt: at,
  updatedAt: at,
};
const preview: SegmentPreview = {
  access: 'CRM',
  items: [{ membershipId: id, status: 'ACTIVE', customerStatus: 'ACTIVE', joinedAt: at }],
  total: 2,
  totalKind: 'EXACT',
  nextCursor: 'next',
  freshness: { asOf: at, sourceAsOf: at, status: 'CURRENT' },
  attachmentDays: 365,
  storeIds: null,
  windowAsOf: at,
};
const emptyList = { items: [], nextCursor: null, asOf: at };
test('B13 composes scoped rules, previews and saves a version with no send action', async ({
  page,
  mount,
}) => {
  const bodies: unknown[] = [];
  await page.route('**/segments/api**', async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (request.method() === 'POST') {
      bodies.push(request.postDataJSON());
      await route.fulfill({ json: url.pathname.endsWith('preview') ? preview : saved });
    } else await route.fulfill({ json: url.pathname.endsWith('capabilities') ? cap : emptyList });
  });
  const component = await mount(<SegmentsConsoleStory />);
  await component.getByLabel('Toute l’enseigne').uncheck();
  await component.getByLabel('Paris').check();
  await component
    .getByRole('combobox', { name: 'Récence', exact: true })
    .selectOption('NOT_WITHIN');
  await component.getByLabel('Fenêtre de récence (jours)').fill('30');
  await component.getByLabel('Filtrer la fréquence').check();
  await component.getByLabel('Nombre maximum').fill('0');
  await component.getByRole('button', { name: 'Prévisualiser', exact: true }).click();
  await expect(component.getByRole('heading', { name: '2 membres correspondants' })).toBeVisible();
  await expect(component.getByText(/Fenêtres d’activité arrêtées/u)).toBeVisible();
  await expect(component.getByRole('link', { name: 'Consulter la fiche' })).toHaveAttribute(
    'href',
    /membershipId=/u,
  );
  expect(bodies[0]).toMatchObject({
    definition: {
      storeIds: [id],
      rules: [
        { field: 'recency', mode: 'NOT_WITHIN', days: 30 },
        { field: 'frequency', days: 30, min: 0, max: 0 },
      ],
    },
  });
  await component.getByLabel('Nom du segment').fill('Clients réguliers');
  await expect(component.getByRole('region', { name: 'Prévisualisation' })).toHaveCount(0);
  await component.getByRole('button', { name: 'Enregistrer le segment', exact: true }).click();
  await expect(component.getByText('Segment enregistré · version 1')).toBeVisible();
  await expect(component.getByRole('button', { name: /Envoyer|Campagne/u })).toHaveCount(0);
  await page.screenshot({ path: '/tmp/fideleo-segments-desktop.png', fullPage: true });
});
test('Marketing sees aggregates and never tier/consent, members or customer links', async ({
  page,
  mount,
}) => {
  await page.route('**/segments/api**', async (route) => {
    const url = route.request().url();
    await route.fulfill({
      json: url.includes('capabilities')
        ? { ...cap, access: 'AGGREGATE', canFilterTenantFacts: false, tierDefinitions: [] }
        : url.includes('preview')
          ? { ...preview, access: 'AGGREGATE', items: [], nextCursor: null }
          : emptyList,
    });
  });
  const component = await mount(<SegmentsConsoleStory />);
  await component.getByRole('button', { name: 'Prévisualiser', exact: true }).click();
  await expect(component.getByText(/Vue agrégée/u)).toBeVisible();
  await expect(component.getByText(id)).toHaveCount(0);
  await expect(component.getByRole('link')).toHaveCount(0);
  await expect(component.getByLabel('Niveau de fidélité')).toHaveCount(0);
  await expect(component.getByRole('group', { name: 'Consentement email' })).toHaveCount(0);
});
test('412 keeps draft and sends If-Match; reload404 purges forbidden definition', async ({
  page,
  mount,
}) => {
  let loads = 0,
    match = '';
  const sensitive = {
    ...saved,
    definition: { ...definition, rules: [{ field: 'consent', values: ['DENIED', 'UNSET'] }] },
  };
  await page.route('**/segments/api**', async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (request.method() === 'PUT') {
      match = request.headers()['if-match'] ?? '';
      await route.fulfill({ status: 412, json: { code: 'SEGMENT_VERSION_CONFLICT' } });
    } else if (url.pathname.endsWith(id)) {
      loads++;
      await route.fulfill(
        loads === 1 ? { json: sensitive } : { status: 404, json: { code: 'SEGMENT_NOT_FOUND' } },
      );
    } else
      await route.fulfill({
        json: url.pathname.endsWith('capabilities') ? cap : { ...emptyList, items: [saved] },
      });
  });
  const component = await mount(<SegmentsConsoleStory />);
  await component.getByRole('button', { name: saved.name, exact: true }).click();
  await expect(component.getByLabel('Refusé', { exact: true })).toBeChecked();
  await expect(component.getByLabel('Aucune décision', { exact: true })).toBeChecked();
  await expect(component.getByLabel('Accordé', { exact: true })).not.toBeChecked();
  await component.getByLabel('Nom du segment').fill('Mon brouillon');
  await component.getByRole('button', { name: 'Enregistrer une nouvelle version' }).click();
  await expect.poll(() => match).toBe('"1"');
  await expect(component.getByRole('alert')).toContainText('Ta saisie est conservée');
  await expect(component.getByLabel('Nom du segment')).toHaveValue('Mon brouillon');
  await component.getByRole('button', { name: 'Recharger la version 1' }).click();
  await expect(component.getByRole('alert')).toContainText('inaccessible');
  await expect(component.getByRole('group', { name: 'Consentement email' })).toHaveCount(0);
  await expect(component.getByLabel('Nom du segment')).toHaveCount(0);
  await expect(component.getByRole('button', { name: 'Recharger les accès' })).toBeVisible();
});
test('409 removes previous results and a criteria change ignores a delayed reply', async ({
  page,
  mount,
}) => {
  let previews = 0;
  let release: () => void = () => {};
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/segments/api**', async (route) => {
    const url = route.request().url();
    if (url.includes('preview')) {
      previews++;
      if (previews === 2)
        await route.fulfill({ status: 409, json: { code: 'SEGMENT_PREVIEW_CHANGED' } });
      else {
        if (previews === 3) await delayed;
        await route.fulfill({ json: preview });
      }
    } else await route.fulfill({ json: url.includes('capabilities') ? cap : emptyList });
  });
  const component = await mount(<SegmentsConsoleStory />);
  await component.getByRole('button', { name: 'Prévisualiser', exact: true }).click();
  await component.getByRole('button', { name: 'Page suivante des membres' }).click();
  await expect(component.getByRole('alert')).toContainText('Les résultats ont changé');
  await expect(component.getByRole('region', { name: 'Prévisualisation' })).toHaveCount(0);
  await component.getByRole('button', { name: 'Prévisualiser', exact: true }).click();
  await expect.poll(() => previews).toBe(3);
  await component.getByRole('combobox', { name: 'Récence', exact: true }).selectOption('WITHIN');
  release();
  await expect(component.getByRole('region', { name: 'Prévisualisation' })).toHaveCount(0);
  await expect(component.getByRole('button', { name: 'Prévisualiser', exact: true })).toBeEnabled();
});
test('mobile handles denied access, retry, empty and unavailable results', async ({
  page,
  mount,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let fail = true,
    count = 0;
  await page.route('**/segments/api**', async (route) => {
    const url = route.request().url();
    if (fail) {
      await route.fulfill({ status: 403, json: {} });
      return;
    }
    if (url.includes('preview')) {
      count++;
      await route.fulfill({
        json:
          count === 1
            ? { ...preview, total: 0, items: [], nextCursor: null }
            : {
                ...preview,
                total: null,
                totalKind: 'UNAVAILABLE',
                items: [],
                nextCursor: null,
                freshness: { asOf: at, sourceAsOf: null, status: 'UNAVAILABLE' },
              },
      });
    } else await route.fulfill({ json: url.includes('capabilities') ? cap : emptyList });
  });
  const component = await mount(<SegmentsConsoleStory />);
  await expect(component.getByRole('alert')).toContainText('Accès interdit');
  fail = false;
  await component.getByRole('button', { name: 'Recharger les accès' }).click();
  await component.getByRole('button', { name: 'Prévisualiser', exact: true }).click();
  await expect(
    component.getByText('Aucun membre ne correspond. Ce segment peut être enregistré.'),
  ).toBeVisible();
  await component.getByRole('button', { name: 'Prévisualiser', exact: true }).click();
  await expect(component.getByRole('heading', { name: 'Estimation indisponible' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.screenshot({ path: '/tmp/fideleo-segments-mobile.png', fullPage: true });
});
