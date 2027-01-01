import { expect, test } from '@playwright/experimental-ct-react';
import { ResultsStory } from './results.story';

test('shows measured results for all stores, with formulas and a table view', async ({
  mount,
  page,
}) => {
  const component = await mount(<ResultsStory />);
  await expect(component.getByText('Passages', { exact: true }).first()).toBeVisible();
  await expect(component.getByText('35 %')).toBeVisible();
  await expect(component.getByText('7 sur 20 venus au moins 2 jours différents')).toBeVisible();
  await expect(component.getByRole('img', { name: /Passages par jour/u })).toBeVisible();
  await expect(component.getByText(/aucun gain en dirhams/u)).toBeVisible();
  expect(await page.evaluate(() => window.resultsRequests)).toEqual([
    { storeId: null, from: '2026-11-18', to: '2026-12-17' },
  ]);

  await component.getByLabel('Période').selectOption('7');
  await component
    .getByLabel('Magasin', { exact: true })
    .selectOption('20000000-0000-4000-8000-000000000001');
  await expect
    .poll(() => page.evaluate(() => window.resultsRequests?.at(-1)))
    .toEqual({
      storeId: '20000000-0000-4000-8000-000000000001',
      from: '2026-12-11',
      to: '2026-12-17',
    });
  await component.getByText('Voir le détail par jour').click();
  await expect(component.locator('details').getByRole('row')).toHaveCount(8);
});

test('never offers all stores to a manager', async ({ mount }) => {
  const component = await mount(<ResultsStory role="MANAGER" />);
  await expect(component.getByLabel('Magasin', { exact: true }).locator('option')).toHaveText([
    'Médina',
  ]);
});

test('keeps cashiers out', async ({ mount }) => {
  const component = await mount(<ResultsStory role="CASHIER" />);
  await expect(component.getByText(/Réservé au propriétaire/u)).toBeVisible();
});

test('compares stores, explains the 30-day return and exports only counts (FID-61)', async ({
  mount,
  page,
}) => {
  const component = await mount(<ResultsStory />);
  await expect(
    component.getByText('3 sur 12 nouveaux clients du 18 oct. au 16 nov.'),
  ).toBeVisible();
  const table = component.getByRole('region', { name: 'Comparaison des magasins' });
  await expect(table.getByRole('row')).toHaveCount(3);
  await expect(table.getByRole('row').nth(1)).toContainText('Médina');
  await expect(component.getByText(/n’additionnez pas les lignes/u)).toBeVisible();
  for (const width of [1366, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await page.screenshot({ path: `test-results/results-${width}.png`, fullPage: true });
  }
  const pending = page.waitForEvent('download');
  await component.getByRole('button', { name: 'Télécharger en CSV' }).click();
  const file = await pending;
  expect(file.suggestedFilename()).toBe('resultats-2026-11-18-2026-12-17.csv');
});

test('a single store has no comparison and a young business no return rate (FID-61)', async ({
  mount,
}) => {
  const component = await mount(<ResultsStory stores={1} members={0} />);
  await expect(component.getByText(/Pas encore de recul/u)).toBeVisible();
  await expect(component.getByText('Comparer les magasins')).toHaveCount(0);
});
