import { expect, test } from '@playwright/experimental-ct-react';
import { InvitationsStory } from './invitations.story';

const csv = 'E-mail;Nom;Téléphone\nn@x.ma;Nadia;0612345678\n;Omar;612345679\n;Vide;\n';

test('imports a file, invites on WhatsApp, undoes and records a refusal', async ({
  mount,
  page,
  context,
}) => {
  await context.route('https://wa.me/**', (route) => route.fulfill({ body: 'WhatsApp' }));
  const component = await mount(<InvitationsStory />);
  await component
    .getByLabel('Fichier CSV')
    .setInputFiles({ name: 'clients.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(component.getByText('2 clients prêts à importer')).toBeVisible();
  await expect(component.getByText('1 ligne ignorée')).toBeVisible();
  const submit = component.getByRole('button', { name: 'Importer 2 clients' });
  await expect(submit).toBeDisabled();
  await component.getByRole('checkbox').check();
  await submit.click();
  await expect(component.getByText('2 clients ajoutés à votre liste.')).toBeVisible();
  // L'adresse e-mail du fichier n'est jamais envoyée.
  expect(await page.evaluate(() => window.invitationCalls)).toEqual([
    [
      'import',
      [
        { name: 'Nadia', phone: '+212612345678' },
        { name: 'Omar', phone: '+212612345679' },
      ],
    ],
  ]);

  const popup = context.waitForEvent('page');
  await component.getByRole('link', { name: 'Inviter Nadia sur WhatsApp' }).click();
  expect((await popup).url()).toContain('https://wa.me/212612345678?text=Bonjour%20Nadia');
  await expect(component.getByRole('button', { name: 'Invités (1)' })).toBeVisible();
  await component.getByRole('button', { name: /Message pas envoyé/u }).click();
  await expect(component.getByRole('button', { name: 'À inviter (2)' })).toBeVisible();

  await component.getByRole('button', { name: 'Ne plus contacter Nadia' }).click();
  await expect(component.getByText(/Définitif/u)).toBeVisible();
  await component.getByRole('button', { name: 'Confirmer' }).click();
  await component.getByRole('button', { name: 'Ne plus contacter (1)' }).click();
  await expect(component.getByText('06 12 34 56 78')).toBeVisible();
  await expect(component.getByText('Nadia', { exact: true })).toHaveCount(0);

  await component.getByRole('button', { name: 'Supprimer toute la liste' }).click();
  await component.getByRole('button', { name: 'Tout supprimer' }).click();
  await expect(component.getByRole('button', { name: 'À inviter (0)' })).toBeVisible();
  await expect(component.getByRole('button', { name: 'Ne plus contacter (1)' })).toBeVisible();
});

test('explains unreadable lists, a closed import and an unpublished store', async ({ mount }) => {
  const closed = await mount(<InvitationsStory enabled={false} />);
  await expect(closed.getByText('Bientôt disponible')).toBeVisible();
  await expect(closed.getByLabel('Fichier CSV')).toHaveCount(0);
  await closed.unmount();

  const component = await mount(<InvitationsStory published={false} />);
  const paste = component.getByRole('textbox');
  await paste.fill('bonjour');
  await expect(component.getByText(/Aucun numéro de téléphone lisible/u)).toBeVisible();
  await paste.fill('Nadia\t0612345678');
  await component.getByRole('checkbox').check();
  await component.getByRole('button', { name: 'Importer 1 client' }).click();
  await expect(component.getByRole('link', { name: 'Publier le magasin' })).toBeVisible();
  await expect(component.getByRole('link', { name: /sur WhatsApp/u })).toHaveCount(0);
});
