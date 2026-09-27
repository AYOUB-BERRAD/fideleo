import { expect, test } from '@playwright/experimental-ct-react';
import { EngagementConsoleStory } from './engagement-console.story';

test('B11/B12 preserve DRAFT input after 422 and network failures', async ({ mount }) => {
  const component = await mount(<EngagementConsoleStory behavior="VALIDATION_THEN_OFFLINE" />);
  const tier = component.getByRole('group', { name: 'Niveau 1' });
  await tier.getByLabel('Nom').fill('Niveau conservé');
  await component.getByRole('button', { name: 'Enregistrer les niveaux' }).click();
  await expect(component.getByRole('alert')).toContainText('422');
  await expect(tier.getByLabel('Nom')).toHaveValue('Niveau conservé');

  const base = component.getByRole('heading', { name: 'Programme et gain de base' }).locator('..');
  await base.getByLabel('Fuseau IANA').fill('Africa/Nouakchott');
  await base.getByRole('button', { name: 'Enregistrer le DRAFT' }).click();
  await expect(component.getByRole('alert')).toContainText('saisie est conservée');
  await expect(base.getByLabel('Fuseau IANA')).toHaveValue('Africa/Nouakchott');
});

for (const status of ['PUBLISHED', 'RETIRED'] as const) {
  test(`${status} versions are visibly read-only and expose no mutation or publication control`, async ({
    mount,
  }) => {
    const component = await mount(<EngagementConsoleStory status={status} />);
    await expect(component.getByText('strictement en lecture seule')).toBeVisible();
    await expect(component.getByLabel('Fuseau IANA')).toBeDisabled();
    await expect(component.getByRole('button', { name: /Enregistrer/u })).toHaveCount(0);
    await expect(component.getByRole('button', { name: /Publier/u })).toHaveCount(0);
  });
}

test('publication sends the observed If-Match and keeps form input after 412', async ({
  mount,
  page,
}) => {
  const component = await mount(<EngagementConsoleStory behavior="PRECONDITION" />);
  await component.getByRole('group', { name: 'Niveau 1' }).getByLabel('Nom').fill('Or local');
  await component.getByRole('button', { name: 'Enregistrer les niveaux' }).click();
  await component.getByRole('button', { name: 'Lancer la preview et la simulation' }).click();
  await component.getByLabel(/Je confirme la publication/u).check();
  await component.getByRole('button', { name: 'Publier cette ProgramVersion' }).click();
  await expect(component.getByRole('alert')).toContainText('412');
  await expect(component.getByRole('group', { name: 'Niveau 1' }).getByLabel('Nom')).toHaveValue(
    'Or local',
  );
  expect(await page.evaluate(() => window.engagementIfMatch)).toBe('"published-1"');
  expect(await page.evaluate(() => window.engagementDraftIfMatch)).toBe('"draft-1790467200000"');
});

test('rejects previews from different DRAFT revisions before publication', async ({ mount }) => {
  const component = await mount(<EngagementConsoleStory behavior="PREVIEW_REVISION_MISMATCH" />);
  await component.getByRole('button', { name: 'Lancer la preview et la simulation' }).click();
  await expect(component.getByRole('alert')).toContainText('DRAFT a changé');
  await component.getByLabel(/Je confirme la publication/u).check();
  await expect(
    component.getByRole('button', { name: 'Publier cette ProgramVersion' }),
  ).toBeDisabled();
});

test('blocks publication while a configuration section is dirty', async ({ mount }) => {
  const component = await mount(<EngagementConsoleStory />);
  await component.getByRole('group', { name: 'Niveau 1' }).getByLabel('Nom').fill('Non enregistré');
  await expect(component.getByText(/Enregistrez chaque section modifiée/u)).toBeVisible();
  await component.getByLabel(/Je confirme la publication/u).check();
  await expect(
    component.getByRole('button', { name: 'Publier cette ProgramVersion' }),
  ).toBeDisabled();
});

test('locks a published version even when its follow-up reread is offline', async ({ mount }) => {
  const component = await mount(<EngagementConsoleStory behavior="PUBLISH_REREAD_OFFLINE" />);
  await component.getByRole('button', { name: 'Lancer la preview et la simulation' }).click();
  await component.getByLabel(/Je confirme la publication/u).check();
  await component.getByRole('button', { name: 'Publier cette ProgramVersion' }).click();
  await expect(component.getByText('PUBLISHED · v2')).toBeVisible();
  await expect(component.getByText(/Version publiée et verrouillée/u)).toBeVisible();
  await expect(component.getByRole('button', { name: 'Publier cette ProgramVersion' })).toHaveCount(
    0,
  );
  await expect(component.getByRole('link', { name: 'v2 · PUBLISHED' })).toBeVisible();
  await expect(component.getByRole('link', { name: 'v2 · DRAFT' })).toHaveCount(0);
  await expect(
    component.getByRole('button', { name: 'Créer une nouvelle ProgramVersion DRAFT' }),
  ).toBeVisible();
});

test('requires a fresh simulation after a saved configuration change', async ({ mount }) => {
  const component = await mount(<EngagementConsoleStory behavior="PRECONDITION" />);
  await component.getByRole('group', { name: 'Niveau 1' }).getByLabel('Nom').fill('Or local');
  await component.getByRole('button', { name: 'Enregistrer les niveaux' }).click();
  await component.getByLabel(/Je confirme la publication/u).check();
  await expect(component.getByText(/simulation fraîches avant de publier/u)).toBeVisible();
  await expect(
    component.getByRole('button', { name: 'Publier cette ProgramVersion' }),
  ).toBeDisabled();
  await component.getByRole('button', { name: 'Lancer la preview et la simulation' }).click();
  await expect(
    component.getByRole('button', { name: 'Publier cette ProgramVersion' }),
  ).toBeEnabled();
});

test('synchronizes streak timezones and keeps them dirty after a program timezone change', async ({
  mount,
}) => {
  const component = await mount(<EngagementConsoleStory behavior="SUCCESS" withStreak />);
  const base = component.getByRole('heading', { name: 'Programme et gain de base' }).locator('..');
  const streak = component.getByRole('group', { name: 'Streak 1' });
  await base.getByLabel('Fuseau IANA').fill('UTC');
  await expect(streak.getByLabel('Fuseau IANA')).toHaveValue('UTC');
  await base.getByRole('button', { name: 'Enregistrer le DRAFT' }).click();
  await expect(component.getByText(/Enregistrez chaque section modifiée/u)).toBeVisible();
  await component.getByLabel(/Je confirme la publication/u).check();
  await expect(
    component.getByRole('button', { name: 'Publier cette ProgramVersion' }),
  ).toBeDisabled();
});

test('preserves every earning rule when saving base configuration', async ({ mount, page }) => {
  const component = await mount(<EngagementConsoleStory behavior="SUCCESS" withMultipleRules />);
  await component.getByLabel('Fuseau IANA').fill('UTC');
  await component.getByRole('button', { name: 'Enregistrer le DRAFT' }).click();
  const rules = await page.evaluate(
    () =>
      (
        window.engagementConfigurationBody as {
          rules: Array<{ priority: number; config: { type: string; units?: number } }>;
        }
      ).rules,
  );
  expect(rules).toEqual([
    { priority: 1, trigger: 'QUALIFYING_ACTIVITY', config: { type: 'FIXED_POINTS', units: 2 } },
    { priority: 2, trigger: 'QUALIFYING_ACTIVITY', config: { type: 'FIXED_POINTS', units: 7 } },
  ]);
});

test('clears mode-bound RewardVersion benefits and requires their sections to be saved', async ({
  mount,
}) => {
  const component = await mount(<EngagementConsoleStory behavior="SUCCESS" withBenefits />);
  const tier = component.getByRole('group', { name: 'Niveau 1' });
  const challenge = component.getByRole('group', { name: 'Challenge 1' });
  await expect(tier.getByLabel('RewardVersion UUID')).not.toHaveValue('');
  await expect(challenge.getByLabel('RewardVersion UUID optionnelle')).not.toHaveValue('');
  await component.getByLabel('Mode').selectOption('VISITS');
  await expect(tier.getByLabel('RewardVersion UUID')).toHaveValue('');
  await expect(challenge.getByLabel('RewardVersion UUID optionnelle')).toHaveValue('');
  await expect(component.getByRole('status').filter({ hasText: 'RewardVersions' })).toBeVisible();
  await component.getByRole('button', { name: 'Enregistrer le DRAFT' }).click();
  await component.getByLabel(/Je confirme la publication/u).check();
  await expect(
    component.getByRole('button', { name: 'Publier cette ProgramVersion' }),
  ).toBeDisabled();
});

test('validates base and rule payloads before the first mutation', async ({ mount, page }) => {
  const component = await mount(<EngagementConsoleStory behavior="COUNT" />);
  await component.getByLabel('Points entiers par activité').fill('0');
  await component.getByRole('button', { name: 'Enregistrer le DRAFT' }).click();
  await expect(component.getByRole('alert')).toContainText('422');
  expect(await page.evaluate(() => window.engagementRequestCount)).toBe(0);
});

test('validates an empty effective date before creating the first DRAFT', async ({
  mount,
  page,
}) => {
  const component = await mount(<EngagementConsoleStory behavior="COUNT" withoutVersion />);
  await component.getByLabel('Prise d’effet').fill('');
  await component.getByRole('button', { name: 'Créer le DRAFT' }).click();
  await expect(component.getByRole('alert')).toContainText('422');
  await expect(component.getByRole('alert')).toContainText('prise d’effet');
  expect(await page.evaluate(() => window.engagementRequestCount)).toBe(0);
});

test('validates challenge dates before ISO conversion or network mutation', async ({
  mount,
  page,
}) => {
  const component = await mount(<EngagementConsoleStory behavior="COUNT" withBenefits />);
  const challenge = component.getByRole('group', { name: 'Challenge 1' });
  await challenge.getByLabel('Début').fill('');
  await component.getByRole('button', { name: 'Enregistrer les challenges' }).click();
  await expect(component.getByRole('alert')).toContainText('422');
  await expect(component.getByRole('alert')).toContainText('dates de début et de fin');
  expect(await page.evaluate(() => window.engagementRequestCount)).toBe(0);
});

test('rejects invalid Reward expiry instead of serializing it as a perpetual benefit', async ({
  mount,
  page,
}) => {
  const component = await mount(<EngagementConsoleStory behavior="COUNT" withBenefits />);
  await component
    .getByRole('group', { name: 'Niveau 1' })
    .getByLabel('Expiration (jours)')
    .fill('abc');
  await component.getByRole('button', { name: 'Enregistrer les niveaux' }).click();
  await expect(component.getByRole('alert')).toContainText('422');
  await expect(component.getByRole('alert')).toContainText('nombre entier');
  expect(await page.evaluate(() => window.engagementRequestCount)).toBe(0);

  await component
    .getByRole('group', { name: 'Challenge 1' })
    .getByLabel('Expiration Reward (jours)')
    .fill('Infinity');
  await component.getByRole('button', { name: 'Enregistrer les challenges' }).click();
  await expect(component.getByRole('alert')).toContainText('422');
  await expect(component.getByRole('alert')).toContainText('nombre entier');
  expect(await page.evaluate(() => window.engagementRequestCount)).toBe(0);
});

test('invalidates stale previews and validates an empty simulation instant locally', async ({
  mount,
  page,
}) => {
  const component = await mount(<EngagementConsoleStory behavior="SUCCESS" withBenefits />);
  await component.getByRole('button', { name: 'Lancer la preview et la simulation' }).click();
  await expect(component.getByRole('heading', { name: 'Gain de base', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.engagementRequestCount)).toBe(2);

  await component.getByLabel('Instant métier occurred_at').fill('');
  await expect(component.getByRole('heading', { name: 'Gain de base', exact: true })).toHaveCount(
    0,
  );
  await component.getByRole('button', { name: 'Lancer la preview et la simulation' }).click();
  await expect(component.getByRole('alert')).toContainText('422');
  await expect(component.getByRole('alert')).toContainText('occurred_at');
  expect(await page.evaluate(() => window.engagementRequestCount)).toBe(2);
});

test('controls are keyboard reachable and expose labelled errors', async ({ mount, page }) => {
  const component = await mount(<EngagementConsoleStory />);
  await component.getByLabel('Mode').focus();
  await page.keyboard.press('Tab');
  await expect(component.getByLabel('Fuseau IANA')).toBeFocused();
  await component.getByRole('button', { name: 'Enregistrer les niveaux' }).click();
  await expect(component.getByRole('alert')).toBeVisible();
});

test.describe('local datetime fields', () => {
  test.use({ timezoneId: 'Europe/Paris' });

  test('round-trips server instants without shifting them in a non-UTC browser', async ({
    mount,
  }) => {
    const component = await mount(<EngagementConsoleStory />);
    const effectiveFrom = component.getByLabel('Prise d’effet');
    await expect(effectiveFrom).toHaveValue('2026-10-01T02:00');
    await expect
      .poll(() =>
        effectiveFrom.evaluate((element) =>
          new Date((element as HTMLInputElement).value).toISOString(),
        ),
      )
      .toBe('2026-10-01T00:00:00.000Z');
  });

  test('preserves the original offset for unchanged values in the repeated DST hour', async ({
    mount,
    page,
  }) => {
    const component = await mount(
      <EngagementConsoleStory behavior="SUCCESS" repeatedDst withBenefits />,
    );
    await expect(component.getByLabel('Prise d’effet')).toHaveValue('2026-10-25T02:30');
    await expect(
      component.getByRole('group', { name: 'Challenge 1' }).getByLabel('Début'),
    ).toHaveValue('2026-10-25T02:30');

    await component.getByRole('button', { name: 'Enregistrer le DRAFT' }).click();
    await component.getByRole('button', { name: 'Enregistrer les challenges' }).click();

    expect(
      await page.evaluate(
        () => (window.engagementConfigurationBody as { effectiveFrom: string }).effectiveFrom,
      ),
    ).toBe('2026-10-25T01:30:00.000Z');
    expect(
      await page.evaluate(
        () =>
          (
            window.engagementChallengesBody as {
              challenges: Array<{ startsAt: string }>;
            }
          ).challenges[0]?.startsAt,
      ),
    ).toBe('2026-10-25T01:30:00.000Z');
  });

  test('rejects nonexistent spring-DST wall times on every mutation path', async ({
    mount,
    page,
  }) => {
    const baseComponent = await mount(<EngagementConsoleStory behavior="COUNT" />);
    await baseComponent.getByLabel('Prise d’effet').fill('2026-03-29T02:30');
    await baseComponent.getByRole('button', { name: 'Enregistrer le DRAFT' }).click();
    await expect(baseComponent.getByRole('alert')).toContainText('422');
    expect(await page.evaluate(() => window.engagementRequestCount)).toBe(0);
    await baseComponent.unmount();

    const challengeComponent = await mount(
      <EngagementConsoleStory behavior="COUNT" withBenefits />,
    );
    await challengeComponent
      .getByRole('group', { name: 'Challenge 1' })
      .getByLabel('Début')
      .fill('2026-03-29T02:30');
    await challengeComponent.getByRole('button', { name: 'Enregistrer les challenges' }).click();
    await expect(challengeComponent.getByRole('alert')).toContainText('422');
    expect(await page.evaluate(() => window.engagementRequestCount)).toBe(0);
    await challengeComponent.unmount();

    const simulationComponent = await mount(
      <EngagementConsoleStory behavior="COUNT" withBenefits />,
    );
    await simulationComponent.getByLabel('Instant métier occurred_at').fill('2026-03-29T02:30');
    await simulationComponent
      .getByRole('button', { name: 'Lancer la preview et la simulation' })
      .click();
    await expect(simulationComponent.getByRole('alert')).toContainText('422');
    expect(await page.evaluate(() => window.engagementRequestCount)).toBe(0);
  });
});
