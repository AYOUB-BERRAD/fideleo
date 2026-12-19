import { expect, test } from '@playwright/experimental-ct-react';
import { RemindersStory } from './reminders.story';

test('shows the four reminders with their texts, then saves the settings', async ({
  mount,
  page,
}) => {
  const component = await mount(<RemindersStory />);
  await expect(component.getByText('Bienvenue chez Café Atlas')).toBeVisible();
  await expect(component.getByText('Votre récompense est prête')).toBeVisible();
  await expect(component.getByText('Café Atlas pense à vous')).toBeVisible();
  await expect(component.getByText('Joyeux anniversaire !')).toBeVisible();
  await expect(component.getByText('Envoyées ces 30 derniers jours : 12')).toBeVisible();

  await component.getByLabel('Relance Récompense prête').uncheck();
  await component.getByLabel("Délai d'absence").selectOption('45');
  await component.getByLabel('Relance Anniversaire').uncheck();
  await component.getByRole('button', { name: 'Enregistrer les réglages' }).click();
  await expect(component.getByText('Réglages enregistrés.')).toBeVisible();
  expect(await page.evaluate(() => window.reminderSaves)).toEqual([
    {
      tenantId: '10000000-0000-4000-8000-000000000001',
      welcomeEnabled: true,
      rewardReadyEnabled: false,
      winbackEnabled: true,
      winbackDays: 45,
      birthdayEnabled: false,
    },
  ]);
});

test('disables the absence delay when the winback reminder is off', async ({ mount }) => {
  const component = await mount(<RemindersStory />);
  await component.getByLabel('Relance Client absent').uncheck();
  await expect(component.getByLabel("Délai d'absence")).toBeDisabled();
});

test('keeps cashiers and analysts out', async ({ mount }) => {
  for (const role of ['CASHIER', 'ANALYST'] as const) {
    const component = await mount(<RemindersStory role={role} />);
    await expect(component.getByText(/Réservé au propriétaire/u)).toBeVisible();
    await component.unmount();
  }
});
