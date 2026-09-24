import { expect, test } from '@playwright/experimental-ct-react';
import { SettingsStory } from './settings.story';

test.beforeEach(async ({ page }) => {
  await page.evaluate(() => {
    localStorage.clear();
    window.settingsAccess = 'ACTIVE';
  });
});

test('navigates B24 with the keyboard and keeps a logical focus order', async ({ mount, page }) => {
  const component = await mount(<SettingsStory />);
  await page.keyboard.press('Tab');
  await expect(
    component.getByRole('link', { name: 'Accueil Business', exact: true }),
  ).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(component.getByRole('link', { name: 'Paramètres', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  const tenant = component.getByLabel('Enseigne des paramètres');
  await expect(tenant).toBeFocused();
  await expect(component.getByRole('status')).toContainText('Enseigne : Maison A');
  await page.keyboard.press('Tab');
  await expect(component.getByLabel('Magasin des paramètres')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(component.getByRole('link', { name: 'Retour à l’accueil Business' })).toBeFocused();
});

test('removes B24 tenant/store data automatically when the current access is revoked', async ({
  mount,
  page,
}) => {
  const component = await mount(<SettingsStory />);
  await expect(component.getByRole('status')).toContainText('Maison A');
  await page.evaluate(() => {
    window.settingsAccess = 'REVOKED';
  });
  await expect(component.getByText('Paramètres indisponibles')).toBeVisible();
  await expect(component.getByText('Maison A')).toHaveCount(0);
});
