import { test, expect } from '@playwright/experimental-ct-react';
import type { Campaign, Segment } from '@fideleo/contracts';
import { CampaignsConsoleStory } from './campaigns-console.story';
const id = '22222222-2222-4222-8222-222222222222',
  at = '2026-10-05T12:00:00.000Z';
const segment: Segment = {
  id,
  name: 'Clients réguliers',
  version: 1,
  definition: { version: 1, storeIds: null, rules: [] },
  createdAt: at,
  updatedAt: at,
};
const saved: Campaign = {
  accessContext: 'a'.repeat(64),
  id,
  name: 'Invitation',
  channel: 'EMAIL',
  content: { subject: 'Bonjour', body: 'Passe nous voir.' },
  segmentId: id,
  segmentVersion: 1,
  scheduledAt: '2026-10-06T12:00:00.000Z',
  revision: 1,
  version: 1,
  status: 'DRAFT',
  definition: segment.definition,
  delivery: 'NOT_CONFIGURED',
  approvedAt: null,
  audienceAsOf: null,
  audienceCount: null,
  preparedAt: null,
  createdAt: at,
  updatedAt: at,
};
const empty = { accessContext: 'a'.repeat(64), items: [], nextAfter: null, asOf: at };
test.beforeEach(async ({ page }) => {
  await page.route('**/segments/api**', (route) =>
    route.fulfill({ json: { items: [segment], nextCursor: null, asOf: at } }),
  );
});
test('B14 composes plain text, previews, approves, schedules and pauses without a send path', async ({
  page,
  mount,
}) => {
  let current = saved;
  const calls: string[] = [];
  await page.route('**/campaigns/api**', async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname;
    calls.push(req.method() + ' ' + path);
    if (req.method() === 'GET') return route.fulfill({ json: path.endsWith(id) ? current : empty });
    if (path.endsWith('preview'))
      return route.fulfill({
        json: {
          content: req.postDataJSON().content,
          channel: 'EMAIL',
          accessContext: 'a'.repeat(64),
          totalCandidates: 1,
          asOf: at,
          delivery: 'NOT_CONFIGURED',
        },
      });
    if (path.endsWith('approve'))
      current = {
        ...current,
        status: 'APPROVED',
        revision: 2,
        approvedAt: at,
        audienceAsOf: at,
        audienceCount: 1,
      };
    else if (path.endsWith('schedule')) current = { ...current, status: 'SCHEDULED', revision: 3 };
    else if (path.endsWith('pause'))
      current = {
        ...current,
        status: 'PAUSED',
        revision: 4,
        approvedAt: null,
        audienceAsOf: null,
        audienceCount: null,
      };
    else {
      expect(req.headers()['idempotency-key']).toMatch(/^[a-f0-9-]{36}$/u);
      current = { ...saved, ...req.postDataJSON() };
    }
    await route.fulfill({ json: current });
  });
  const component = await mount(<CampaignsConsoleStory />);
  await component.getByLabel('Nom de la campagne').fill('Invitation');
  await component.getByLabel('Segment', { exact: true }).selectOption(id + ':1');
  await component.getByLabel('Objet de l’email').fill('Bonjour');
  await component.getByLabel('Message', { exact: true }).fill('<script>unsafe()</script>');
  await component.getByLabel('Date de préparation (heure locale)').fill('2026-10-06T12:00');
  await component.getByRole('button', { name: 'Prévisualiser sans envoi' }).click();
  await expect(
    component.getByRole('region', { name: 'Prévisualisation de campagne' }),
  ).toContainText('<script>unsafe()</script>');
  expect(await page.locator('script').filter({ hasText: 'unsafe()' }).count()).toBe(0);
  await component.getByRole('button', { name: 'Enregistrer le brouillon' }).click();
  await component.getByRole('button', { name: 'Approuver et figer l’audience' }).click();
  await expect(
    component.getByText(/Ce nombre n’est pas un nombre de destinataires éligibles/u),
  ).toBeVisible();
  await component.getByRole('button', { name: 'Programmer la préparation' }).click();
  await expect(component.getByRole('heading', { name: 'Programmée', exact: true })).toBeVisible();
  await component.getByRole('button', { name: 'Mettre en pause' }).click();
  await expect(component.getByRole('heading', { name: 'En pause', exact: true })).toBeVisible();
  expect(calls.some((x) => /\/send|\/deliver/u.test(x))).toBe(false);
  await expect(component.getByRole('button', { name: /^Envoyer/u })).toHaveCount(0);
  await page.screenshot({ path: '/tmp/fideleo-campaigns-desktop.png', fullPage: true });
});
test('editing an approved date/content blocks scheduling until save and reapproval', async ({
  page,
  mount,
}) => {
  const approved = {
    ...saved,
    status: 'APPROVED',
    approvedAt: at,
    audienceAsOf: at,
    audienceCount: 1,
  };
  await page.route('**/campaigns/api**', (route) =>
    route.fulfill({
      json: new URL(route.request().url()).pathname.endsWith(id)
        ? approved
        : { ...empty, items: [approved] },
    }),
  );
  const c = await mount(<CampaignsConsoleStory />);
  await c.getByRole('button', { name: 'Invitation', exact: true }).click();
  await expect(c.getByRole('button', { name: 'Programmer la préparation' })).toBeEnabled();
  await c.getByLabel('Message', { exact: true }).fill('Nouveau message');
  await expect(c.getByRole('button', { name: 'Programmer la préparation' })).toBeDisabled();
  await expect(c.getByText(/Modifications non enregistrées/u)).toBeVisible();
});
test('412 preserves draft but blocks stale approval until explicit reload', async ({
  page,
  mount,
}) => {
  await page.route('**/campaigns/api**', (route) =>
    route.request().method() === 'PUT'
      ? route.fulfill({ status: 412, json: { code: 'CAMPAIGN_VERSION_CONFLICT' } })
      : route.fulfill({
          json: new URL(route.request().url()).pathname.endsWith(id)
            ? saved
            : { ...empty, items: [saved] },
        }),
  );
  const c = await mount(<CampaignsConsoleStory />);
  await c.getByRole('button', { name: 'Invitation', exact: true }).click();
  await c.getByLabel('Message', { exact: true }).fill('Saisie conservée');
  await c.getByRole('button', { name: 'Enregistrer le brouillon' }).click();
  await expect(c.getByRole('alert')).toContainText('Cette campagne a changé');
  await expect(c.getByLabel('Message', { exact: true })).toHaveValue('Saisie conservée');
  await expect(c.getByRole('button', { name: 'Approuver et figer l’audience' })).toBeDisabled();
  await c.getByRole('button', { name: 'Recharger cette campagne' }).click();
  await expect(c.getByLabel('Message', { exact: true })).toHaveValue(saved.content.body);
});
for (const status of [401, 403, 404])
  test(`${status} purges campaign content, list, preview and segment context`, async ({
    page,
    mount,
  }) => {
    let revoked = false;
    await page.route('**/campaigns/api**', (route) =>
      revoked
        ? route.fulfill({ status, json: { code: 'CAMPAIGN_NOT_FOUND' } })
        : route.fulfill({
            json: new URL(route.request().url()).pathname.endsWith(id)
              ? saved
              : { ...empty, items: [saved] },
          }),
    );
    const c = await mount(<CampaignsConsoleStory />);
    await c.getByRole('button', { name: 'Invitation', exact: true }).click();
    // La campagne doit être chargée avant le retrait d'accès, sinon rien n'est à purger.
    const reload = c.getByRole('button', { name: 'Recharger cette campagne' });
    await expect(reload).toBeEnabled();
    revoked = true;
    await reload.click();
    await expect(c.getByRole('alert')).toBeVisible();
    await expect(c.getByLabel('Message', { exact: true })).toHaveCount(0);
    await expect(c.getByText('Invitation', { exact: true })).toHaveCount(0);
  });
test('a late preview from another tenant cannot restore protected content', async ({
  page,
  mount,
}) => {
  let release!: () => void, entered!: () => void;
  const pending = new Promise<void>((r) => {
      release = r;
    }),
    started = new Promise<void>((r) => {
      entered = r;
    });
  await page.route('**/campaigns/api**', async (route) => {
    if (route.request().url().includes('/preview')) {
      entered();
      await pending;
      return route.fulfill({
        json: {
          content: { subject: 'Secret ancien tenant', body: 'Ancien contenu' },
          channel: 'EMAIL',
          accessContext: 'a'.repeat(64),
          totalCandidates: 1,
          asOf: at,
          delivery: 'NOT_CONFIGURED',
        },
      });
    }
    return route.fulfill({ json: empty });
  });
  const c = await mount(<CampaignsConsoleStory />);
  await c.getByRole('button', { name: 'Prévisualiser sans envoi' }).click();
  await started;
  await c.getByRole('button', { name: 'Changer de tenant' }).click();
  release();
  await expect(c.getByLabel('Nom de la campagne')).toBeVisible();
  await expect(c.getByText('Secret ancien tenant')).toHaveCount(0);
});
test('mobile prepared state reports no delivery or consent-based statistics', async ({
  page,
  mount,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const prepared = {
    ...saved,
    status: 'PREPARED',
    approvedAt: at,
    audienceAsOf: at,
    audienceCount: 1,
    preparedAt: at,
  };
  await page.route('**/campaigns/api**', (route) =>
    route.fulfill({
      json: new URL(route.request().url()).pathname.endsWith(id)
        ? prepared
        : { ...empty, items: [prepared] },
    }),
  );
  const c = await mount(<CampaignsConsoleStory />);
  await c.getByRole('button', { name: 'Invitation', exact: true }).click();
  await expect(c.getByRole('heading', { name: 'Prête, livraison non configurée' })).toBeVisible();
  await expect(c.getByText(/Aucun envoi effectué/u)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.screenshot({ path: '/tmp/fideleo-campaigns-mobile.png', fullPage: true });
});

for (const reason of ['role change', 'store withdrawal'])
  test(`purges protected content on ${reason} even when the next page returns200`, async ({
    page,
    mount,
  }) => {
    await page.route('**/campaigns/api**', (route) => {
      const url = new URL(route.request().url());
      return route.fulfill({
        json: url.searchParams.has('after')
          ? { ...empty, accessContext: 'b'.repeat(64) }
          : url.pathname.endsWith(id)
            ? saved
            : { ...empty, items: [saved], nextAfter: id },
      });
    });
    const c = await mount(<CampaignsConsoleStory />);
    await c.getByRole('button', { name: 'Invitation', exact: true }).click();
    await c.getByRole('button', { name: 'Campagnes suivantes' }).click();
    await expect(c.getByRole('alert')).toBeVisible();
    await expect(c.getByLabel('Message', { exact: true })).toHaveCount(0);
    await expect(c.getByRole('button', { name: 'Invitation', exact: true })).toHaveCount(0);
  });

for (const race of [false, true])
  test(`segment paging purges context before stale cursor can preserve data (${race ? 'concurrent cursor invalidation' : 'changed campaign context'})`, async ({
    page,
    mount,
  }) => {
    let paging = false,
      staleSegmentReads = 0;
    await page.route('**/segments/api**', (route) => {
      if (new URL(route.request().url()).searchParams.has('cursor')) {
        staleSegmentReads++;
        return route.fulfill({ status: 422, json: { code: 'SEGMENT_INVALID' } });
      }
      return route.fulfill({ json: { items: [segment], nextCursor: 'old-scope', asOf: at } });
    });
    await page.route('**/campaigns/api**', (route) =>
      route.fulfill({
        json: new URL(route.request().url()).pathname.endsWith(id)
          ? saved
          : {
              ...empty,
              items: [saved],
              accessContext: paging && !race ? 'b'.repeat(64) : 'a'.repeat(64),
            },
      }),
    );
    const c = await mount(<CampaignsConsoleStory />);
    await c.getByRole('button', { name: 'Invitation', exact: true }).click();
    paging = true;
    await c.getByRole('button', { name: 'Segments suivants' }).click();
    await expect(c.getByRole('alert')).toBeVisible();
    await expect(c.getByLabel('Message', { exact: true })).toHaveCount(0);
    expect(staleSegmentReads).toBe(race ? 1 : 0);
  });

test.describe('B14 local scheduling across DST', () => {
  test.use({ timezoneId: 'Europe/Paris' });

  test('preserves the exact UTC instant when editing content during the repeated local hour', async ({
    page,
    mount,
  }) => {
    const laterOccurrence = {
      ...saved,
      scheduledAt: '2026-10-25T01:30:00.000Z',
    };
    let submitted: Record<string, unknown> | undefined;
    await page.route('**/campaigns/api**', async (route) => {
      const request = route.request();
      if (request.method() === 'PUT') {
        submitted = request.postDataJSON() as Record<string, unknown>;
        return route.fulfill({
          json: { ...laterOccurrence, ...submitted, revision: 2, version: 2 },
        });
      }
      return route.fulfill({
        json: new URL(request.url()).pathname.endsWith(id)
          ? laterOccurrence
          : { ...empty, items: [laterOccurrence] },
      });
    });
    const component = await mount(<CampaignsConsoleStory />);
    await component.getByRole('button', { name: 'Invitation', exact: true }).click();
    await expect(component.getByLabel('Date de préparation (heure locale)')).toHaveValue(
      '2026-10-25T02:30',
    );
    await component.getByLabel('Message', { exact: true }).fill('Contenu corrigé');
    await component.getByRole('button', { name: 'Enregistrer le brouillon' }).click();
    await expect.poll(() => submitted?.scheduledAt).toBe(laterOccurrence.scheduledAt);
  });

  test('rejects a nonexistent spring-forward local time before preview', async ({
    page,
    mount,
  }) => {
    let previewCalls = 0;
    await page.route('**/campaigns/api**', (route) => {
      if (new URL(route.request().url()).pathname.endsWith('preview')) previewCalls++;
      return route.fulfill({ json: empty });
    });
    const component = await mount(<CampaignsConsoleStory />);
    await component.getByLabel('Nom de la campagne').fill('Heure d’été');
    await component.getByLabel('Segment', { exact: true }).selectOption(id + ':1');
    await component.getByLabel('Objet de l’email').fill('Bonjour');
    await component.getByLabel('Message', { exact: true }).fill('Message');
    await component.getByLabel('Date de préparation (heure locale)').fill('2027-03-28T02:30');
    await component.getByRole('button', { name: 'Prévisualiser sans envoi' }).click();
    await expect(component.getByRole('alert')).toContainText(
      'heure locale n’existe pas ou est ambiguë',
    );
    expect(previewCalls).toBe(0);
  });
});
