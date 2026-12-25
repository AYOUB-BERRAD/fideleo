import { expect, test } from '@playwright/experimental-ct-react';
import {
  ArchiveRewardForm,
  CreateRewardForm,
  CreateRewardVersionForm,
  PublishRewardVersionForm,
  RewardPagination,
  UpdateStockForm,
  UpdateVersionForm,
} from '../app/rewards/reward-forms';

const tenantId = '5dc74e93-385a-4cac-955c-938e12ee8c90';
const programId = '6e3d36e0-a778-4169-aefe-66254b9a2cf7';
const rewardId = '3865e927-f1e9-42b8-958e-b4b98bfd2bc6';
const versionId = '41057956-e9e2-485f-9bb8-1469dbd403c0';
const storeId = '35d0042d-41b9-46ea-8252-2909d4604daf';
const version = {
  id: versionId,
  unit: 'POINTS' as const,
  description: 'Description initiale',
  costUnits: '10',
  conditions: { kind: 'ALWAYS' as const },
  revision: '3',
};

test('B10 completes the catalogue workflow without manually entering identifiers or revisions', async ({
  mount,
  page,
}) => {
  const component = await mount(
    <main>
      <CreateRewardForm
        tenantId={tenantId}
        programs={[{ id: programId, name: 'Programme fidélité', unit: 'POINTS' }]}
        operationKey="create-key"
      />
      <UpdateVersionForm
        tenantId={tenantId}
        rewardId={rewardId}
        rewardName="Café offert"
        version={version}
        operationKey="update-key"
      />
      <PublishRewardVersionForm
        tenantId={tenantId}
        rewardId={rewardId}
        rewardName="Café offert"
        versionId={versionId}
        publishedVersion={0}
        operationKey="publish-key"
      />
      <UpdateStockForm
        tenantId={tenantId}
        rewardId={rewardId}
        rewardName="Café offert"
        store={{ id: storeId, name: 'Centre' }}
        stock={undefined}
        operationKey="stock-key"
      />
      <CreateRewardVersionForm
        tenantId={tenantId}
        rewardId={rewardId}
        rewardName="Café offert"
        template={version}
        operationKey="version-key"
      />
      <ArchiveRewardForm
        tenantId={tenantId}
        rewardId={rewardId}
        rewardName="Café offert"
        revision="4"
        operationKey="archive-key"
      />
      <ol>
        {Array.from({ length: 11 }, (_, index) => (
          <li key={index}>Récompense {index + 1}</li>
        ))}
      </ol>
      <RewardPagination tenantId={tenantId} trail={[]} nextCursor="next-page-cursor" />
    </main>,
  );

  await expect(component.locator('input[name="rewardId"]:visible')).toHaveCount(0);
  await expect(component.locator('input[name="versionId"]:visible')).toHaveCount(0);
  await expect(component.locator('input[name="revision"]:visible')).toHaveCount(0);

  const create = component.getByRole('form', { name: 'Créer une récompense' });
  await create.getByLabel('Nom').fill('Café offert');
  await create.getByLabel('Description').fill('Un café de la carte');
  await create.getByRole('button', { name: 'Créer le brouillon' }).click();
  await expect(create.getByRole('status')).toHaveText('Modification enregistrée.');

  const update = component.getByRole('form', { name: 'Modifier le brouillon de Café offert' });
  await expect(update.getByLabel('Coût')).toHaveValue('10');
  await update.getByLabel('Description').fill('Description modifiée');
  await update.getByRole('button', { name: 'Enregistrer' }).click();

  await component.getByRole('button', { name: 'Publier Café offert' }).click();

  const stock = component.getByRole('form', { name: 'Stock de Café offert à Centre' });
  await stock.getByLabel('Quantité restante').fill('25');
  await stock.getByRole('button', { name: 'Mettre à jour le stock' }).click();

  const nextVersion = component.getByRole('form', { name: 'Créer une version de Café offert' });
  await expect(nextVersion.getByLabel('Description')).toHaveValue('Description initiale');
  await nextVersion.getByRole('button', { name: 'Préparer la nouvelle version' }).click();

  const archive = component.getByRole('button', { name: 'Archiver Café offert' });
  await expect(archive).toBeDisabled();
  await component.getByLabel('Je confirme le retrait définitif').check();
  await archive.click();

  expect(await page.evaluate(() => window.rewardSubmissions)).toEqual([
    expect.objectContaining({
      kind: 'create',
      values: expect.objectContaining({
        programId,
        unit: 'POINTS',
        idempotencyKey: 'create-key',
      }),
    }),
    expect.objectContaining({
      kind: 'update',
      values: expect.objectContaining({ rewardId, versionId, revision: '3' }),
    }),
    expect.objectContaining({
      kind: 'publish',
      values: expect.objectContaining({ rewardId, versionId, publishedVersion: '0' }),
    }),
    expect.objectContaining({
      kind: 'stock',
      values: expect.objectContaining({
        rewardId,
        storeId,
        revision: '0',
        remainingQuantity: '25',
      }),
    }),
    expect.objectContaining({
      kind: 'version',
      values: expect.objectContaining({ rewardId, unit: 'POINTS' }),
    }),
    expect.objectContaining({
      kind: 'archive',
      values: expect.objectContaining({ rewardId, revision: '4' }),
    }),
  ]);
  await expect(component.getByRole('listitem')).toHaveCount(11);
  await expect(component.getByRole('link', { name: 'Page suivante' })).toHaveAttribute(
    'href',
    /cursor=next-page-cursor/u,
  );
});
