import { expect, test } from '@playwright/experimental-ct-react';
import { StoresStory } from './stores.story';

test('the owner adds a store, then sees what is left to do (FID-110)', async ({ mount, page }) => {
  const component = await mount(<StoresStory />);
  const stores = component.getByRole('list', { name: 'Magasins' }).getByRole('listitem');
  await expect(stores).toHaveCount(1);
  const field = component.getByLabel('Nom du nouveau magasin');
  await field.fill('Refusé');
  await component.getByRole('button', { name: 'Ajouter' }).click();
  await expect(component.getByText('Le commerce est suspendu.')).toBeVisible();
  await expect(field).toHaveValue('Refusé');
  await expect(stores).toHaveCount(1);

  await field.fill('Guéliz');
  await component.getByRole('button', { name: 'Ajouter' }).click();
  await expect(component.getByText('Guéliz est ajouté.')).toBeVisible();
  await expect(stores).toHaveCount(2);
  await expect(component.getByRole('link', { name: /publier dans l’annuaire/u })).toHaveAttribute(
    'href',
    /storeId=20000000-0000-4000-8000-000000000002/u,
  );
  await expect(component.getByRole('link', { name: /stock de ses récompenses/u })).toBeVisible();
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 800 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await page.screenshot({ path: `test-results/stores-${width}.png`, fullPage: true });
  }
});

test('renaming needs a different name (FID-110)', async ({ mount, page }) => {
  const component = await mount(<StoresStory />);
  const rename = component.getByRole('button', { name: 'Renommer' });
  await expect(rename).toBeDisabled();
  await component.getByLabel('Nom du magasin Médina').fill('Ancienne médina');
  await rename.click();
  await expect(component.getByText('Nom enregistré.')).toBeVisible();
  expect(await page.evaluate(() => window.storeWrites)).toEqual([
    {
      tenantId: '10000000-0000-4000-8000-000000000001',
      storeId: '20000000-0000-4000-8000-000000000001',
      name: 'Ancienne médina',
    },
  ]);
});

test('keeps other roles out of store management (FID-110)', async ({ mount }) => {
  const component = await mount(<StoresStory role="MANAGER" />);
  await expect(component.getByText('Réservé au propriétaire')).toBeVisible();
});
