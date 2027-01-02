import { expect, test } from '@playwright/experimental-ct-react';
import { CardDesignStory } from './card-design.story';

const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

test('changes every setting with a live preview, then saves', async ({ mount, page }) => {
  const component = await mount(<CardDesignStory />);
  const apple = component.getByTestId('carte-apple');
  const save = component.getByRole('button', { name: 'Enregistrer ma carte' });
  await expect(save).toBeDisabled();
  await component.getByLabel('Thème Café').check();
  await expect(apple).toHaveCSS('background-color', 'rgb(59, 33, 22)');
  await expect(component.getByTestId('carte-google')).toHaveCSS(
    'background-color',
    'rgb(59, 33, 22)',
  );
  await component.getByLabel('Élégant').check();
  await expect(apple.locator('text').first()).toHaveAttribute('font-family', 'Playfair Display');
  await component.getByLabel('Zellige').check();
  await component.getByLabel('Tasse').check();
  await save.click();
  await expect(component.getByText(/Carte enregistrée/u)).toBeVisible();
  await expect(save).toBeDisabled();
  expect(await page.evaluate(() => window.cardSaves)).toEqual([
    {
      tenantId: '10000000-0000-4000-8000-000000000001',
      cardColor: '#3B2116',
      stampColor: '#F4C98B',
      font: 'ELEGANT',
      pattern: 'ZELLIGE',
      stampIcon: 'TASSE',
    },
  ]);
});

test('adds, removes and refuses a logo, and cancels changes', async ({ mount }) => {
  const component = await mount(<CardDesignStory />);
  const file = component.locator('input[type=file]');
  await file.setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: pixel });
  await expect(component.getByTestId('carte-apple').locator('image')).toHaveCount(1);
  await expect(component.getByLabel('Affiche')).toHaveCount(0);
  await component.getByRole('button', { name: 'Retirer le logo' }).click();
  await expect(component.getByLabel('Affiche')).toBeVisible();
  await file.setInputFiles({ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('x') });
  await expect(component.getByText(/Choisis une image PNG/u)).toBeVisible();
  await component.getByLabel('Pois').check();
  await component.getByRole('button', { name: 'Annuler' }).click();
  await expect(component.getByLabel('Vagues')).toBeChecked();
});

test('shows a ready reward and the points card in the example', async ({ mount }) => {
  const component = await mount(<CardDesignStory />);
  const apple = component.getByTestId('carte-apple');
  await component.getByLabel('Avancement du client d’exemple').fill('10');
  await expect(apple.getByText('Code de retrait')).toBeVisible();
  await component.getByLabel('Avancement du client d’exemple').fill('9');
  await expect(apple.getByText('1 tampon', { exact: true })).toBeVisible();
  await component.getByLabel('Carte à points').check();
  await expect(apple.getByText('50 points')).toBeVisible();
});

test('keeps the choices after a failed save, and keeps cashiers out', async ({ mount }) => {
  const component = await mount(<CardDesignStory failing />);
  await component.getByLabel('Pois').check();
  await component.getByRole('button', { name: 'Enregistrer ma carte' }).click();
  await expect(component.getByText(/Carte indisponible/u)).toBeVisible();
  await expect(component.getByLabel('Pois')).toBeChecked();
  await component.unmount();
  const cashier = await mount(<CardDesignStory role="CASHIER" />);
  await expect(cashier.getByText('Réservé au propriétaire et aux managers')).toBeVisible();
});
