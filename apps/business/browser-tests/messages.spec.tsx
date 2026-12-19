import { expect, test } from '@playwright/experimental-ct-react';
import { MerchantMessagesStory } from './messages.story';

test('writes a message, previews it and sends it after confirmation', async ({ mount, page }) => {
  const component = await mount(<MerchantMessagesStory />);
  await expect(component.getByText('clients peuvent recevoir votre message.')).toBeVisible();
  await component.getByLabel('Titre du message').fill('Offre du jour');
  await component.getByLabel('Texte du message').fill('Un café offert pour deux achetés.');
  await expect(component.getByLabel('Aperçu du message')).toContainText('Offre du jour');
  await component.getByRole('button', { name: 'Envoyer le message' }).click();
  await expect(component.getByText(/Envoyer ce message à 12 clients/u)).toBeVisible();
  expect(await page.evaluate(() => window.merchantMessageSends)).toEqual([]);
  await component.getByRole('button', { name: 'Confirmer l’envoi' }).click();
  await expect(component.getByText(/Message envoyé à 12 cartes/u)).toBeVisible();
  await expect(component.getByText(/Prochain envoi possible/u)).toBeVisible();
  expect(await page.evaluate(() => window.merchantMessageSends)).toEqual([
    {
      tenantId: '10000000-0000-4000-8000-000000000001',
      header: 'Offre du jour',
      body: 'Un café offert pour deux achetés.',
    },
  ]);
});

test('blocks sending without consenting customers or during the weekly wait', async ({ mount }) => {
  const empty = await mount(<MerchantMessagesStory audience={0} />);
  await empty.getByLabel('Titre du message').fill('Offre');
  await empty.getByLabel('Texte du message').fill('Texte');
  await expect(empty.getByRole('button', { name: 'Envoyer le message' })).toBeDisabled();
  await empty.unmount();

  const waiting = await mount(<MerchantMessagesStory nextAllowedAt="2026-12-26T10:00:00.000Z" />);
  await expect(waiting.getByText(/Prochain envoi possible/u)).toBeVisible();
  await expect(waiting.getByLabel('Titre du message')).toHaveCount(0);
});

test('keeps cashiers and analysts out', async ({ mount }) => {
  for (const role of ['CASHIER', 'ANALYST'] as const) {
    const component = await mount(<MerchantMessagesStory role={role} />);
    await expect(component.getByText(/Réservé au propriétaire/u)).toBeVisible();
    await component.unmount();
  }
});
