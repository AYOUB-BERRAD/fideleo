import { expect, test } from '@playwright/experimental-ct-react';
import { PublicSiteStory } from './public-site.story';

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1366, height: 768 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
  { width: 360, height: 640 },
]) {
  test(`public message and demo CTA fit before scrolling at ${viewport.width}x${viewport.height}`, async ({
    mount,
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    const component = await mount(<PublicSiteStory />);
    const title = component.getByRole('heading', { level: 1 });
    const cta = component.getByRole('link', { name: 'Voir la démonstration' }).first();
    await expect(title).toBeVisible();
    await expect(cta).toBeVisible();
    const bounds = await cta.boundingBox();
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      viewport.width,
    );
    await page.screenshot({
      path: testInfo.outputPath(`public-${viewport.width}x${viewport.height}.png`),
      fullPage: true,
    });
  });
}

test('keyboard users can skip navigation, use the guided demo and read the FAQ', async ({
  mount,
  page,
}) => {
  const component = await mount(<PublicSiteStory />);
  await page.keyboard.press('Tab');
  await expect(component.getByRole('link', { name: 'Aller au contenu principal' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(component.getByRole('main')).toBeFocused();
  const step = component.getByRole('button', { name: 'Présenter son QR' });
  await step.focus();
  await page.keyboard.press('Space');
  await expect(step).toHaveAttribute('aria-pressed', 'true');
  await expect(
    component.getByRole('heading', { name: 'Un geste simple en magasin.' }),
  ).toBeVisible();
  await page.keyboard.press('Tab');
  const next = component.getByRole('button', { name: 'Retrouver ses avantages' });
  await expect(next).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(next).toHaveAttribute('aria-pressed', 'true');
  await expect(
    component.getByRole('heading', { name: 'Une progression qui se comprend.' }),
  ).toBeVisible();
  const question = component.getByText('Les points sont-ils partagés entre enseignes ?', {
    exact: false,
  });
  await question.focus();
  await page.keyboard.press('Enter');
  await expect(
    component.getByText('Non. Chaque programme est indépendant.', { exact: false }),
  ).toBeVisible();
});

test('demo stays illustrative and never collects contacts or performs a business request', async ({
  mount,
  page,
}) => {
  const requests: string[] = [];
  await page.route('**/*', async (route) => {
    if (route.request().method() !== 'GET')
      requests.push(`${route.request().method()} ${route.request().url()}`);
    await route.continue();
  });
  const component = await mount(<PublicSiteStory />);
  for (const button of await component.getByRole('button').all()) await button.click();
  await expect(component.locator('form, input, textarea')).toHaveCount(0);
  await expect(component.getByText('En préparation', { exact: true })).toHaveCount(3);
  await expect(
    component.getByText('Les points n’ont aucune valeur monétaire.', { exact: false }),
  ).toBeVisible();
  await expect(
    component.getByText('Exemple illustratif, sans compte ni collecte de contacts.', {
      exact: false,
    }),
  ).toBeVisible();
  expect(requests).toEqual([]);
});

test('narrow screens and reduced motion retain readable, keyboard-operable content', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const component = await mount(<PublicSiteStory />);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  const button = component.getByRole('button', { name: 'Présenter son QR' });
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  const focus = await button.evaluate((element) => getComputedStyle(element).outlineStyle);
  expect(focus).not.toBe('none');
});

test('one sign-in button for everyone, without naming the internal console (FID-101)', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });
  const component = await mount(<PublicSiteStory />);
  const signIn = component.getByRole('banner').getByRole('link', { name: 'Connexion' });
  await expect(signIn).toBeVisible();
  await expect(signIn).toHaveAttribute('href', '/connexion');
  await expect(component.getByText(/superadmin|console/iu)).toHaveCount(0);
  await expect(component.locator('a[href^="/admin"]')).toHaveCount(0);
});
