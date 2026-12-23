import { expect, test } from '@playwright/experimental-ct-react';
import { PublicDirectoryStory, DirectorySettingsStory } from './public-directory.story';
const tenant = '11111111-1111-4111-8111-111111111111',
  id = '22222222-2222-4222-8222-222222222222';
const store = {
  id,
  tenantId: tenant,
  tenantName: 'Maison Atlas',
  name: 'Atlas Centre',
  category: 'RETAIL',
  city: 'Rabat',
  address: '12 rue publique',
  benefits: 'Des avantages en magasin',
  latitude: 34.02,
  longitude: -6.83,
  timezone: 'Africa/Casablanca',
  hours: { monday: [{ opensAt: '09:00', closesAt: '18:00' }] },
  isOpen: true,
  distanceKm: null,
  program: {
    id: '33333333-3333-4333-8333-333333333333',
    name: 'Programme Atlas',
    version: 1,
    mode: 'POINTS',
  },
};
const result = (items: unknown[] = [store], nextCursor: string | null = null) => ({
  items,
  nextCursor,
  asOf: '2026-10-05T12:00:00.000Z',
});
test('anonymous manual search, map/list, explicit deep link, and no request for location until action', async ({
  page,
  mount,
}) => {
  const bodies: Record<string, unknown>[] = [];
  await page.route('**/discover/api/search', (route) => {
    bodies.push(route.request().postDataJSON());
    return route.fulfill({ json: result() });
  });
  const component = await mount(<PublicDirectoryStory />);
  await expect(component.getByRole('heading', { name: 'Atlas Centre' })).toBeVisible();
  await expect(
    component.getByRole('img', { name: 'Carte géographique des commerces affichés' }),
  ).toBeVisible();
  await expect(
    component.getByRole('link', { name: 'Découvrir et rejoindre dans l’application' }),
  ).toHaveAttribute('href', 'fideleo://discover/' + tenant);
  expect(bodies[0]?.nearby).toBeUndefined();
  await component.getByLabel('Ville', { exact: true }).fill('Rabat');
  await component.getByRole('combobox', { name: 'Catégorie', exact: true }).selectOption('RETAIL');
  await component.getByRole('button', { name: 'Rechercher', exact: true }).click();
  await expect.poll(() => bodies.at(-1)?.city).toBe('Rabat');
  expect(bodies.at(-1)?.category).toBe('RETAIL');
  const marker = component.getByRole('link', { name: 'Voir Atlas Centre dans la liste' });
  await marker.focus();
  await expect(marker).toBeFocused();
  await page.keyboard.press('Enter');
  expect(new URL(page.url()).hash).toBe('#store-' + id);
});
test('geolocation denial leaves the manual city search usable', async ({ page, mount }) => {
  const bodies: Record<string, unknown>[] = [];
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition: (_ok: unknown, fail: (e: object) => void) => fail({ code: 1 }) },
    }),
  );
  await page.route('**/discover/api/search', (route) => {
    bodies.push(route.request().postDataJSON());
    return route.fulfill({ json: result() });
  });
  const component = await mount(<PublicDirectoryStory />);
  await component.getByRole('button', { name: 'Utiliser ma position' }).click();
  await expect(component.getByText(/Localisation refusée/)).toBeVisible();
  await component.getByLabel('Ville', { exact: true }).fill('Rabat');
  await component.getByRole('button', { name: 'Rechercher', exact: true }).click();
  await expect.poll(() => bodies.at(-1)?.city).toBe('Rabat');
  expect(bodies.every((b) => !b.nearby)).toBe(true);
});
test('consented coordinates travel only in request body, and clearing or revoking removes them', async ({
  page,
  mount,
  context,
}) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 34.02, longitude: -6.83 });
  const bodies: Record<string, unknown>[] = [];
  await page.route('**/discover/api/search', (route) => {
    bodies.push(route.request().postDataJSON());
    expect(route.request().url()).not.toContain('34.02');
    return route.fulfill({ json: result() });
  });
  const component = await mount(<PublicDirectoryStory />);
  await component.getByRole('button', { name: 'Utiliser ma position' }).click();
  await expect
    .poll(() => bodies.at(-1)?.nearby)
    .toEqual({ latitude: 34.02, longitude: -6.83, radiusKm: 10, consent: true });
  expect(
    await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage })),
  ).not.toContain('34.02');
  await component.getByRole('button', { name: 'Effacer ma position' }).click();
  await expect.poll(() => bodies.at(-1)?.nearby).toBeUndefined();
  await component.getByRole('button', { name: 'Utiliser ma position' }).click();
  await expect.poll(() => bodies.at(-1)?.nearby).toBeTruthy();
  await context.clearPermissions();
  await expect(component.getByText(/Autorisation retirée/)).toBeVisible();
  await expect.poll(() => bodies.at(-1)?.nearby).toBeUndefined();
});
test('pagination replaces earlier rows so withdrawn first-page entries are never relabeled fresh', async ({
  page,
  mount,
}) => {
  let first = true;
  await page.route('**/discover/api/search', (route) => {
    if (first) {
      first = false;
      return route.fulfill({ json: result([store], 'next') });
    }
    return route.fulfill({
      json: result([{ ...store, id: '44444444-4444-4444-8444-444444444444', name: 'Atlas Sud' }]),
    });
  });
  const component = await mount(<PublicDirectoryStory />);
  await expect(component.getByRole('heading', { name: 'Atlas Centre' })).toBeVisible();
  await component.getByRole('button', { name: 'Afficher les commerces suivants' }).click();
  await expect(component.getByRole('heading', { name: 'Atlas Sud' })).toBeVisible();
  await expect(component.getByRole('heading', { name: 'Atlas Centre' })).toHaveCount(0);
});
test('loading, empty, retryable failure, and missing map leave accessible content', async ({
  page,
  mount,
}) => {
  let mode = 'loading',
    release!: () => void;
  const wait = new Promise<void>((r) => {
    release = r;
  });
  await page.evaluate(() =>
    Object.defineProperty(window, 'SVGSVGElement', { configurable: true, value: undefined }),
  );
  await page.route('**/discover/api/search', async (route) => {
    if (mode === 'loading') await wait;
    if (mode === 'error') return route.fulfill({ status: 503, json: {} });
    return route.fulfill({ json: result(mode === 'empty' ? [] : [store]) });
  });
  const component = await mount(<PublicDirectoryStory />);
  await expect(component.getByText('Chargement des commerces…')).toBeVisible();
  mode = 'empty';
  release();
  await expect(component.getByText(/Aucun commerce publié/)).toBeVisible();
  mode = 'error';
  await component.getByRole('button', { name: 'Actualiser les publications' }).click();
  await expect(component.getByRole('alert')).toContainText('indisponible');
  mode = 'ready';
  await component.getByRole('button', { name: 'Réessayer' }).click();
  await expect(component.getByText(/La carte est indisponible/)).toBeVisible();
  await expect(component.getByRole('heading', { name: 'Atlas Centre' })).toBeVisible();
});
test('store detail is withdrawn on refresh and mobile view has no horizontal overflow', async ({
  page,
  mount,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let visible = true;
  await page.route('**/discover/api/stores/*', (route) =>
    route.fulfill({ status: visible ? 200 : 404, json: visible ? store : {} }),
  );
  const component = await mount(<PublicDirectoryStory storeId={id} />);
  await expect(component.getByRole('heading', { name: 'Atlas Centre' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.screenshot({
    path: process.env.FID73_SCREENSHOT_PATH ?? '/tmp/fid73-public-mobile.png',
    fullPage: true,
  });
  visible = false;
  await component.getByRole('button', { name: 'Actualiser les publications' }).click();
  await expect(component.getByRole('alert')).toContainText('plus publiée');
  await expect(component.getByRole('heading', { name: 'Atlas Centre' })).toHaveCount(0);
});
test('Owner explicitly opts in tenant and store, handles version conflict and revocation', async ({
  page,
  mount,
}) => {
  let published = false,
    version = 0,
    conflict = false,
    revoked = false;
  const payloads: Record<string, unknown>[] = [];
  await page.route('**/directory-settings/api**', async (route) => {
    if (revoked) return route.fulfill({ status: 403, json: {} });
    if (route.request().method() === 'PUT') {
      payloads.push(route.request().postDataJSON());
      if (conflict) return route.fulfill({ status: 412, json: {} });
      published = true;
      version++;
      return route.fulfill({ json: { updated: true } });
    }
    return route.fulfill({
      json: {
        published,
        version,
        stores: [{ id, name: 'Atlas Centre', status: 'ACTIVE', version: 0, publication: null }],
      },
    });
  });
  const component = await mount(<DirectorySettingsStory />);
  const tenantBox = component.getByLabel(
    'J’autorise la publication de mon enseigne dans l’annuaire public',
  );
  await expect(tenantBox).not.toBeChecked();
  await tenantBox.check();
  await component.getByRole('button', { name: 'Enregistrer la visibilité de l’enseigne' }).click();
  await expect(tenantBox).toBeChecked();
  expect(payloads[0]).toEqual({ published: true, version: 0 });
  await expect(component.getByText(/^Enseigne autorisée/)).toBeVisible();
  const save = component.getByRole('button', { name: 'Enregistrer la fiche publique' });
  // FID-96 : le résultat reste visible à côté du bouton, sans remonter la page.
  await save.click();
  await expect(component.getByRole('alert')).toHaveText(
    'Champs à remplir : Ville, Adresse publique, Avantages présentés au public.',
  );
  await expect(component.getByRole('alert')).toBeInViewport();
  expect(payloads).toHaveLength(1);
  await component.getByLabel('Ville', { exact: true }).fill('Rabat');
  await component.getByLabel('Adresse publique').fill('12 rue publique');
  await component.getByLabel('Avantages présentés au public').fill('Points en magasin');
  await component
    .getByLabel('J’autorise la publication de cette fiche, de son adresse et de sa position')
    .check();
  conflict = true;
  await save.click();
  await expect(component.getByRole('alert')).toContainText('configuration a changé');
  await expect(component.getByLabel('Adresse publique')).toHaveValue('12 rue publique');
  revoked = true;
  await component.getByRole('button', { name: 'Recharger la configuration' }).click();
  await expect(component.getByRole('alert')).toContainText('Seul le propriétaire');
  await expect(component.getByLabel('Adresse publique')).toHaveCount(0);
});
