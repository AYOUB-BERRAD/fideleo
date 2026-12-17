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
  await component.getByLabel('Magasin').selectOption('20000000-0000-4000-8000-000000000001');
  await expect
    .poll(() => page.evaluate(() => window.resultsRequests?.at(-1)))
    .toEqual({
      storeId: '20000000-0000-4000-8000-000000000001',
      from: '2026-12-11',
      to: '2026-12-17',
    });
  await component.getByText('Voir le détail par jour').click();
  await expect(component.getByRole('row')).toHaveCount(8);
});

test('never offers all stores to a manager', async ({ mount }) => {
  const component = await mount(<ResultsStory role="MANAGER" />);
  await expect(component.getByLabel('Magasin').locator('option')).toHaveText(['Médina']);
});

test('keeps cashiers out', async ({ mount }) => {
  const component = await mount(<ResultsStory role="CASHIER" />);
  await expect(component.getByText(/Réservé au propriétaire/u)).toBeVisible();
});
