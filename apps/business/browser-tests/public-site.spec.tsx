import { expect, test } from '@playwright/experimental-ct-react';
import { PublicSiteStory, TradePageStory } from './public-site.story';

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1366, height: 768 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
  { width: 320, height: 640 },
]) {
  test(`promise and sign-up fit before scrolling at ${viewport.width}x${viewport.height}`, async ({
    mount,
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    const component = await mount(<PublicSiteStory />);
    // Les deux lignes du titre sont placées une à une : c'est elles qui doivent être visibles.
    await expect(component.getByRole('heading', { level: 1 })).toHaveText(
      /Tes clients reviennent/u,
    );
    for (const line of await component.locator('.story__line').all())
      await expect(line).toBeInViewport({ ratio: 1 });
    const cta = component.locator('.story__go').getByRole('link', { name: 'Créer ma carte' });
    await expect(cta).toHaveAttribute('href', '/inscription');
    const bounds = await cta.boundingBox();
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      viewport.width,
    );
    await page.screenshot({
      path: testInfo.outputPath(`public-${viewport.width}.png`),
      fullPage: true,
    });
  });
}

test('scrolling tells the story, with or without 3D (FID-111)', async ({ mount, page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
  const component = await mount(<PublicSiteStory />);
  const story = component.locator('.story');
  await expect(story).toHaveAttribute('data-mode', /live|still/u, { timeout: 20_000 });
  const titles = [
    'reviennent.',
    'Il scanne ton QR.',
    'Tu scannes sa carte.',
    'Son café est offert.',
    'Une carte pour chaque commerce.',
  ];
  for (const [index, title] of titles.entries()) {
    await page.evaluate((part) => {
      const range = document.querySelector('.story')!.clientHeight - window.innerHeight;
      window.scrollTo({ top: range * part, behavior: 'instant' });
    }, index / 4);
    await expect(story).toHaveAttribute('data-scene', String(index));
    await expect(component.getByText(title, { exact: true })).toBeInViewport();
  }
  await expect(component.locator('.story__count b')).toHaveText('10');
});

test('data saving keeps the still card and never downloads the 3D (FID-111)', async ({
  mount,
  page,
}) => {
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'connection', { value: { saveData: true } }),
  );
  const requests: string[] = [];
  page.on('request', (request) => requests.push(request.url()));
  const component = await mount(<PublicSiteStory />);
  await expect(component.locator('.story')).toHaveAttribute('data-mode', 'still');
  await expect(component.locator('.story__still')).toBeVisible();
  expect(requests.filter((url) => /story-scene|three/u.test(url))).toEqual([]);
});

test('keyboard users can skip navigation, set the calculator and read the FAQ', async ({
  mount,
  page,
}) => {
  const component = await mount(<PublicSiteStory />);
  const skip = component.getByRole('link', { name: 'Aller au contenu principal' });
  await skip.focus();
  await page.keyboard.press('Enter');
  await expect(component.getByRole('main')).toBeFocused();
  await expect(component.getByText('+ 2 600 DH')).toBeVisible();
  await component.getByRole('slider', { name: /Clients par jour/u }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(component.getByText('+ 2 880 DH')).toBeVisible();
  await component.getByText('Ça marche sur iPhone et Android ?').focus();
  await page.keyboard.press('Enter');
  await expect(component.getByText('Sur Android, la carte s’ajoute')).toBeVisible();
});

test('the business name stays in the tab and is never sent', async ({ mount, page }) => {
  const component = await mount(<PublicSiteStory />);
  await page.route('**/inscription', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<p>Inscription</p>' }),
  );
  const requests: string[] = [];
  page.on('request', (request) => requests.push(`${request.method()} ${request.url()}`));
  await component.getByLabel('Le nom de ton commerce').fill('Café Atlas');
  await component.getByRole('button', { name: 'Créer ma carte' }).click();
  await page.waitForURL('**/inscription');
  expect(await page.evaluate(() => sessionStorage.getItem('fideleo-nom-commerce'))).toBe(
    'Café Atlas',
  );
  expect(requests.filter((request) => /Atlas|POST/u.test(request))).toEqual([]);
});

test('only delivered features and published prices are announced', async ({ mount }) => {
  const component = await mount(<PublicSiteStory />);
  await expect(component.getByText(/En préparation|\[PRIX\]|\[N\]|TÉMOIGNAGE/u)).toHaveCount(0);
  const offers = component.locator('#tarifs article');
  await expect(offers).toHaveCount(2);
  await expect(offers.nth(1)).toContainText('397 DH / mois');
  await expect(offers.nth(0)).toContainText('Jusqu’à 30 clients');
  await expect(offers.nth(1)).toContainText(/6 mois : 1\s977 DH/u);
  await expect(offers.nth(1)).toContainText(/12 mois : 3\s954 DH/u);
  await expect(component.getByText('C’est un calcul sur ton hypothèse')).toBeVisible();
});

test('the page keeps working when prices are unavailable', async ({ mount }) => {
  const component = await mount(<PublicSiteStory withOffers={false} />);
  await expect(component.getByText('Les tarifs ne s’affichent pas pour le moment.')).toBeVisible();
});

test('a trade page shows its own example, contact and links to the others', async ({
  mount,
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 360, height: 640 });
  const component = await mount(<TradePageStory slug="boulangerie" />);
  await expect(component.getByRole('heading', { level: 1 })).toContainText('Ils viennent');
  await expect(component.getByText('Boulangerie Amal')).toBeVisible();
  await expect(component.getByRole('link', { name: 'Parler sur WhatsApp' })).toHaveAttribute(
    'href',
    'https://wa.me/212600000000',
  );
  await expect(
    component.getByRole('main').getByRole('link', { name: 'Café', exact: true }),
  ).toHaveAttribute('href', '/fideleoo/cafe');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await page.screenshot({ path: testInfo.outputPath('trade-360.png'), fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: testInfo.outputPath('trade-1440.png') });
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
