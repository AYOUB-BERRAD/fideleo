import { expect, test } from '@playwright/experimental-ct-react';
import {
  PremiumBusinessHomeStory,
  PremiumHomeStory,
  PremiumShellStory,
} from './premium-shell.story';

test('desktop shell exposes the real navigation, current route, user and skip link', async ({
  mount,
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const component = await mount(<PremiumBusinessHomeStory />);

  const sidebar = component.getByLabel('Navigation Business');
  await expect(sidebar).toBeVisible();
  await expect(sidebar.getByRole('link', { name: 'Accueil', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(sidebar.getByText('Mahir Attar')).toBeVisible();
  await expect(sidebar.getByText('mahir@example.test')).toBeVisible();
  await expect(sidebar.getByRole('button', { name: 'Déconnexion' })).toBeVisible();
  await expect(component.getByRole('link', { name: 'Aller au contenu principal' })).toBeAttached();
  await page.keyboard.press('Tab');
  await expect(component.getByRole('link', { name: 'Aller au contenu principal' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(component.locator('#business-main')).toBeFocused();
  await page.screenshot({ path: testInfo.outputPath('desktop-1440x900.png'), fullPage: true });
});

test('mobile drawer manages focus, active navigation and Escape without horizontal overflow', async ({
  mount,
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const component = await mount(<PremiumBusinessHomeStory />);
  const trigger = component.getByRole('button', { name: 'Ouvrir le menu' });

  await expect(trigger).toBeVisible();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await expect(
    component.getByRole('button', { name: 'Fermer le menu', exact: true }),
  ).toBeFocused();
  await expect(component.getByRole('link', { name: 'Accueil', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await page.keyboard.press('Escape');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(trigger).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: testInfo.outputPath('mobile-390x844.png'), fullPage: true });
});

test('tablet shell stays inside the viewport and uses the drawer navigation', async ({
  mount,
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  const component = await mount(<PremiumShellStory pathname="/settings" />);
  await expect(component.getByRole('button', { name: 'Ouvrir le menu' })).toBeVisible();
  await expect(component.getByText('Contenu protégé')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(768);
  await page.screenshot({ path: testInfo.outputPath('tablet-768x1024.png'), fullPage: true });
});

test('home contains only real routes and no invented KPI', async ({ mount }) => {
  const component = await mount(<PremiumHomeStory />);
  await expect(component.getByRole('heading', { name: 'Bonjour Mahir' })).toBeVisible();
  for (const [name, href] of [
    ['Onboarding', '/onboarding'],
    ['Opérations', '/operations'],
    ['Rewards', '/rewards'],
    ['Intégrations POS', '/integrations/pos'],
    ['Paramètres', '/settings'],
  ] as const) {
    await expect(
      component.getByRole('link', { name: new RegExp(name, 'u') }).first(),
    ).toHaveAttribute('href', href);
  }
  await expect(component.getByText(/4 892|128 450|\+24 %|327 rewards/iu)).toHaveCount(0);
});
