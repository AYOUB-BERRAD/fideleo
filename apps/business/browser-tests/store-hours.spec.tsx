import { expect, test } from '@playwright/experimental-ct-react';
import { StoreHoursStory } from './store-hours.story';

test('opens a day with a break, copies it to open days and saves', async ({ mount, page }) => {
  const component = await mount(<StoreHoursStory />);
  const monday = component.getByRole('group', { name: 'Lundi' });
  await monday.getByLabel('Ouvert').check();
  await component.getByRole('group', { name: 'Mardi' }).getByLabel('Ouvert').check();
  await monday.getByLabel('Lundi, plage 1, fermeture').fill('12:30');
  await monday.getByRole('button', { name: 'Ajouter une plage (pause)' }).click();
  await component.getByRole('button', { name: 'Enregistrer les horaires' }).click();
  expect(await page.evaluate(() => window.storeHoursSaves)).toBeUndefined();
  await monday.getByLabel('Lundi, plage 2, ouverture').fill('15:00');
  await monday.getByLabel('Lundi, plage 2, fermeture').fill('20:00');
  await monday.getByRole('button', { name: 'Copier sur les jours ouverts' }).click();
  await component.getByRole('button', { name: 'Enregistrer les horaires' }).click();
  await expect(component.getByText('Horaires enregistrés.')).toBeVisible();
  const day = [
    { opensAt: '09:00', closesAt: '12:30' },
    { opensAt: '15:00', closesAt: '20:00' },
  ];
  expect(await page.evaluate(() => window.storeHoursSaves)).toEqual([
    expect.objectContaining({ monday: day, tuesday: day, sunday: [] }),
  ]);
});

test('keeps the entry on screen when saving fails', async ({ mount }) => {
  const component = await mount(<StoreHoursStory conflict />);
  await component.getByRole('group', { name: 'Lundi' }).getByLabel('Ouvert').check();
  await component.getByRole('button', { name: 'Enregistrer les horaires' }).click();
  await expect(component.getByText(/Rechargez la page/u)).toBeVisible();
  await expect(component.getByLabel('Lundi, plage 1, ouverture')).toHaveValue('09:00');
});
