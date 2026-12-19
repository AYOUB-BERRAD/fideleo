import { expect, test } from '@playwright/experimental-ct-react';
import { PosterStory } from './posters.story';

test('prints a bilingual counter poster with the join QR', async ({ mount }) => {
  const component = await mount(<PosterStory />);
  const poster = component.getByRole('region', { name: 'Affiche de Gueliz' });
  await expect(poster.getByRole('img', { name: 'QR code de Café Atlas' })).toBeVisible();
  await expect(poster.locator('[lang="ar"]').first()).toHaveAttribute('dir', 'rtl');
  await expect(poster).toContainText('Un café offert après 10 passages');
  await expect(component.getByRole('button', { name: /Télécharger l.affiche/u })).toBeVisible();
  await expect(component.getByRole('alert')).toHaveCount(0);
});

test('warns before printing the poster of an unpublished store', async ({ mount }) => {
  const component = await mount(<PosterStory published={false} />);
  await expect(component.getByRole('alert')).toContainText('pas encore visible dans l’annuaire');
  await expect(component.getByRole('link', { name: 'Publier le magasin' })).toHaveAttribute(
    'href',
    '/directory-settings',
  );
});
