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
    await expect(component.getByRole('heading', { level: 1 })).toBeVisible();
    const cta = component.getByRole('button', { name: 'Créer ma carte' });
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
  await expect(offers.nth(1)).toContainText('100 DH / mois');
  await expect(offers.nth(1)).toContainText('12 mois : 1 080 DH');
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
  ).toHaveAttribute('href', '/fideleo/cafe');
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
