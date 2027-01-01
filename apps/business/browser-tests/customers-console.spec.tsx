import { expect, test } from '@playwright/experimental-ct-react';
import type {
  Customer360Detail,
  Customer360List,
  Customer360Timeline,
  CustomerNotePage,
} from '@fideleo/contracts';
import { CustomersConsoleStory } from './customers-console.story';
const member = '22222222-2222-4222-8222-222222222222';
const at = '2026-10-05T10:00:00.000Z';
const freshness = { asOf: at, sourceAsOf: at, status: 'CURRENT' as const };
const profile = {
  membershipId: member,
  status: 'ACTIVE' as const,
  customerStatus: 'ACTIVE' as const,
  verifiedEmail: 'client@example.test',
  createdAt: at,
  updatedAt: at,
};
const list: Customer360List = { items: [profile], nextCursor: null, asOf: at, access: 'CRM' };
const detail: Customer360Detail = {
  profile,
  access: 'CRM',
  freshness,
  loyalty: {
    balance: '100',
    available: '80',
    debt: '0',
    activeHolds: '20',
    unit: 'POINTS',
    freshness,
  },
  consent: { decision: 'DENIED', decidedAt: at, freshness },
  departureRisk: {
    version: 'H1',
    level: 'MEDIUM',
    score: 47,
    factors: {
      memberDays: 120,
      totalVisits: 40,
      daysSinceLastVisit: 21,
      visitsLast30Days: 8,
      visitsPrevious30Days: 30,
    },
    asOf: at,
  },
  engagement: {
    freshness,
    tier: {
      name: 'Argent',
      nextName: 'Or',
      qualifyingUnits: '100',
      unitsToNext: '400',
      history: [{ id: member, name: 'Bronze', startsAt: at, endsAt: at, qualifyingUnits: '50' }],
      historyTruncated: true,
    },
    challenges: [],
    streaks: [],
  },
};
const timeline: Customer360Timeline = {
  items: [
    { id: 'membership:' + member, kind: 'MEMBERSHIP_JOINED', occurredAt: at, quantity: null },
  ],
  asOf: at,
  nextCursor: 'snapshot-next',
};
const notes: CustomerNotePage = { items: [], nextCursor: null, asOf: at };

// Les passages à corriger ont leur propre route (FID-104) : absents sauf dans leurs tests.
const customersApi = /\/customers\/api(?!\/corrections)/u;
const correctionsApi = '**/customers/api/corrections**';
test.beforeEach(({ page }) =>
  page.route(correctionsApi, (route) => route.fulfill({ status: 403, json: {} })),
);

test('B06 loads, searches, handles empty results and opens B07 using keyboard', async ({
  page,
  mount,
}) => {
  await page.route(customersApi, async (route) => {
    const url = route.request().url();
    const body = url.includes('/customer-360')
      ? detail
      : url.includes('/timeline')
        ? timeline
        : url.includes('/notes')
          ? notes
          : route.request().method() === 'POST' && Boolean(route.request().postDataJSON()?.search)
            ? { ...list, items: [] }
            : list;
    await route.fulfill({ json: body });
  });
  const component = await mount(<CustomersConsoleStory />);
  await expect(
    component.getByRole('cell', { name: 'client@example.test', exact: true }),
  ).toBeVisible();
  await component.getByRole('button', { name: 'Consulter client@example.test' }).focus();
  await page.keyboard.press('Enter');
  await expect(component.getByRole('heading', { name: 'Fiche client' })).toBeFocused();
  await expect(component.getByText('80', { exact: true })).toBeVisible();
  await expect(component.getByRole('heading', { name: 'Historique des niveaux' })).toBeVisible();
  await expect(component.getByText(/Bronze · depuis le/u)).toBeVisible();
  await expect(component.getByText('Les 20 dernières attributions sont affichées.')).toBeVisible();
  await component.getByRole('button', { name: 'Retour aux clients' }).click();
  await component.getByLabel(/Recherche exacte/u).fill('absent@example.test');
  await component.getByRole('button', { name: 'Rechercher', exact: true }).click();
  await expect(component.getByText('Aucun client ne correspond à votre recherche.')).toBeVisible();
});

test('B07 explains the departure risk, and says when it cannot know (FID-60)', async ({
  page,
  mount,
}) => {
  let risk = detail.departureRisk;
  await page.route(customersApi, async (route) => {
    const url = route.request().url();
    await route.fulfill({
      json: url.includes('/customer-360')
        ? { ...detail, departureRisk: risk }
        : url.includes('/timeline')
          ? timeline
          : notes,
    });
  });
  const component = await mount(<CustomersConsoleStory membershipId={member} />);
  await expect(component.getByText('Moyen · repère 47 sur 100')).toBeVisible();
  await expect(component.getByText('Dernier passage il y a 21 jours')).toBeVisible();
  await expect(
    component.getByText('8 passages sur les 30 derniers jours, 30 sur les 30 jours d’avant'),
  ).toBeVisible();
  await expect(component.getByText(/pas une probabilité/u)).toBeVisible();
  risk = {
    ...detail.departureRisk!,
    level: 'UNKNOWN',
    score: null,
    factors: {
      memberDays: 12,
      totalVisits: 1,
      daysSinceLastVisit: 0,
      visitsLast30Days: 1,
      visitsPrevious30Days: 0,
    },
  };
  await component.getByRole('button', { name: 'Actualiser la fiche' }).click();
  await expect(component.getByText('Pas encore assez d’historique')).toBeVisible();
  await expect(component.getByText(/ce client en est à 12 jours et 1 passage\./u)).toBeVisible();
  await expect(component.getByText(/sur 100/u)).toHaveCount(0);
});

test('the search fields sit under their labels, on one row on a computer (FID-105)', async ({
  page,
  mount,
}) => {
  await page.route(customersApi, (route) => route.fulfill({ json: list }));
  await page.setViewportSize({ width: 1280, height: 800 });
  const component = await mount(
    <div className="business-screen">
      <CustomersConsoleStory />
    </div>,
  );
  const box = async (locator: ReturnType<typeof component.getByLabel>) =>
    (await locator.boundingBox())!;
  const label = await box(component.getByText(/Recherche exacte/u));
  const search = await box(component.getByLabel(/Recherche exacte/u));
  const status = await box(component.getByLabel('Statut'));
  const button = await box(component.getByRole('button', { name: 'Rechercher', exact: true }));
  expect(Math.abs(search.x - label.x)).toBeLessThan(2);
  expect(Math.abs(search.y - status.y)).toBeLessThan(2);
  expect(Math.abs(search.y + search.height - (button.y + button.height))).toBeLessThan(4);
  await page.setViewportSize({ width: 390, height: 800 });
  const narrow = await box(component.getByLabel('Statut'));
  expect(narrow.y).toBeGreaterThan(search.y + search.height);
  expect(narrow.x + narrow.width).toBeLessThanOrEqual(390);
});

test('B06 shows forbidden and allows a retry after network failure', async ({ page, mount }) => {
  let calls = 0;
  await page.route(customersApi, async (route) => {
    calls++;
    if (calls === 1) await route.fulfill({ status: 403, json: {} });
    else if (calls === 2) await route.abort();
    else await route.fulfill({ json: list });
  });
  const component = await mount(<CustomersConsoleStory />);
  await expect(component.getByRole('alert')).toContainText('Accès interdit');
  await component.getByRole('button', { name: 'Rechercher', exact: true }).click();
  await expect(component.getByRole('alert')).toBeVisible();
  await component.getByRole('button', { name: 'Rechercher', exact: true }).click();
  await expect(
    component.getByRole('cell', { name: 'client@example.test', exact: true }),
  ).toBeVisible();
});

test('Cashier renders the minimal profile and never requests CRM sections', async ({
  page,
  mount,
}) => {
  const requests: string[] = [];
  await page.route(customersApi, async (route) => {
    requests.push(route.request().url());
    await route.fulfill({
      json: route.request().url().includes('/customer-360')
        ? {
            ...detail,
            access: 'MINIMAL',
            profile: { ...profile, verifiedEmail: null },
            loyalty: null,
            engagement: null,
            consent: null,
            departureRisk: null,
          }
        : { ...list, access: 'MINIMAL', items: [{ ...profile, verifiedEmail: null }] },
    });
  });
  const component = await mount(<CustomersConsoleStory membershipId={member} />);
  await expect(component.getByText('Profil minimal pour les opérations.')).toBeVisible();
  await expect(component.getByRole('heading', { name: 'Notes de l’équipe' })).toHaveCount(0);
  await expect(component.getByText('client@example.test')).toHaveCount(0);
  expect(requests.some((url) => /\/(notes|timeline)\?/u.test(url))).toBe(false);
});

test('B07 explains stale freshness, paginates the timeline and has no debit/remise action', async ({
  page,
  mount,
}) => {
  let receivedCursor = '';
  await page.route(customersApi, async (route) => {
    const url = new URL(route.request().url());
    let body: unknown = list;
    if (url.pathname.endsWith('customer-360'))
      body = {
        ...detail,
        engagement: {
          ...detail.engagement,
          freshness: { asOf: at, sourceAsOf: '2026-10-04T10:00:00.000Z', status: 'STALE' },
        },
      };
    if (url.pathname.endsWith('timeline')) {
      receivedCursor = url.searchParams.get('cursor') ?? '';
      body = receivedCursor
        ? {
            ...timeline,
            items: [{ id: 'entry-next', kind: 'LOYALTY_CREDIT', quantity: '10', occurredAt: at }],
            nextCursor: null,
          }
        : timeline;
    }
    if (url.pathname.endsWith('notes')) body = notes;
    await route.fulfill({ json: body });
  });
  const component = await mount(<CustomersConsoleStory membershipId={member} />);
  await expect(component.getByText(/Projection en retard/u)).toBeVisible();
  await component.getByRole('button', { name: 'Événements suivants' }).click();
  await expect(component.getByText(/Gain de fidélité/u)).toBeVisible();
  expect(receivedCursor).toBe('snapshot-next');
  await expect(component.getByRole('button', { name: /Débiter|Remettre|Ajuster/u })).toHaveCount(0);
  await page.screenshot({ path: '/tmp/fideleo-customer-360-browser.png', fullPage: true });
});

test('note errors preserve input, disable concurrent submits and recover', async ({
  page,
  mount,
}) => {
  let mutations = 0;
  await page.route(customersApi, async (route) => {
    const request = route.request();
    const url = request.url();
    if (request.method() === 'POST' && url.includes('/notes')) {
      mutations++;
      await route.fulfill(
        mutations === 1
          ? { status: 409, json: {} }
          : {
              status: 201,
              json: {
                id: '33333333-3333-4333-8333-333333333333',
                membershipId: member,
                authorStaffMembershipId: member,
                updatedByStaffMembershipId: member,
                body: request.postDataJSON().body,
                revision: 1,
                createdAt: at,
                updatedAt: at,
              },
            },
      );
      return;
    }
    await route.fulfill({
      json: url.includes('/customer-360')
        ? detail
        : url.includes('/timeline')
          ? timeline
          : url.includes('/notes')
            ? notes
            : list,
    });
  });
  const component = await mount(<CustomersConsoleStory membershipId={member} />);
  const input = component.getByLabel('Nouvelle note');
  await input.fill('Une note conservée');
  await component.getByRole('button', { name: 'Ajouter la note' }).click();
  await expect(component.getByRole('alert')).toContainText('Cette note a changé');
  await expect(input).toHaveValue('Une note conservée');
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await component.getByRole('button', { name: 'Ajouter la note' }).click();
  await expect(component.getByRole('status').filter({ hasText: 'Note enregistrée' })).toBeVisible();
  await expect(input).toHaveValue('');
  expect(mutations).toBe(2);
});

test('closed Customer never renders a note mutation form', async ({ page, mount }) => {
  await page.route(customersApi, async (route) => {
    const url = route.request().url();
    await route.fulfill({
      json: url.includes('/customer-360')
        ? { ...detail, profile: { ...profile, verifiedEmail: null, customerStatus: 'CLOSED' } }
        : url.includes('/timeline')
          ? timeline
          : url.includes('/notes')
            ? notes
            : list,
    });
  });
  const component = await mount(<CustomersConsoleStory membershipId={member} />);
  await expect(component.getByText('Les notes sont masquées pour ce compte fermé.')).toBeVisible();
  await expect(component.getByLabel('Nouvelle note')).toHaveCount(0);
});

test('returning from a closed Customer reloads the list without redisplaying cached PII', async ({
  page,
  mount,
}) => {
  let closed = false;
  let listReads = 0;
  await page.route(customersApi, async (route) => {
    const url = route.request().url();
    if (url.includes('/customer-360')) {
      closed = true;
      await route.fulfill({
        json: { ...detail, profile: { ...profile, customerStatus: 'CLOSED', verifiedEmail: null } },
      });
    } else if (url.includes('/timeline')) await route.fulfill({ json: timeline });
    else if (url.includes('/notes')) await route.fulfill({ json: notes });
    else {
      listReads++;
      await route.fulfill({
        json: closed
          ? { ...list, items: [{ ...profile, customerStatus: 'CLOSED', verifiedEmail: null }] }
          : list,
      });
    }
  });
  const component = await mount(<CustomersConsoleStory />);
  await component.getByRole('button', { name: 'Consulter client@example.test' }).click();
  await expect(component.getByText('Les notes sont masquées pour ce compte fermé.')).toBeVisible();
  await component.getByRole('button', { name: 'Retour aux clients' }).click();
  await expect(component.getByRole('cell', { name: member, exact: true })).toBeVisible();
  await expect(component.getByText('client@example.test', { exact: true })).toHaveCount(0);
  expect(listReads).toBe(2);
});

test('B07 does not label an open assignment current while its projection awaits reevaluation', async ({
  page,
  mount,
}) => {
  let pending = true;
  await page.route(customersApi, async (route) => {
    const url = new URL(route.request().url());
    let body: unknown = notes;
    if (url.pathname.endsWith('customer-360'))
      body = {
        ...detail,
        engagement: {
          ...detail.engagement,
          freshness: pending ? { asOf: at, sourceAsOf: null, status: 'STALE' } : freshness,
          tier: {
            ...detail.engagement!.tier,
            name: 'Aucun',
            history: [
              {
                id: member,
                name: 'Or historique',
                startsAt: at,
                endsAt: pending ? null : at,
                qualifyingUnits: '500',
              },
            ],
          },
        },
      };
    if (url.pathname.endsWith('timeline')) body = timeline;
    await route.fulfill({ json: body });
  });
  const component = await mount(<CustomersConsoleStory membershipId={member} />);
  await expect(component.getByText(/Projection en retard/)).toBeVisible();
  await expect(component.getByText(/Horodatage source non confirmé/)).toBeVisible();
  await expect(component.getByText(/Or historique.*état actuel à confirmer/)).toBeVisible();
  await expect(component.getByText(/Or historique.*en cours/)).toHaveCount(0);
  pending = false;
  await component.getByRole('button', { name: 'Actualiser la fiche' }).click();
  await expect(component.getByText(/Projection en retard/)).toHaveCount(0);
  await expect(component.getByText(/Or historique.*jusqu’au/)).toBeVisible();
});

test('B06 sends email and cursor only in the POST body and keeps URLs free of coordinates', async ({
  page,
  mount,
}) => {
  const requests: Array<{ url: string; method: string; body: unknown }> = [];
  await page.route(customersApi, async (route) => {
    requests.push({
      url: route.request().url(),
      method: route.request().method(),
      body: route.request().postDataJSON(),
    });
    await route.fulfill({ json: list });
  });
  const component = await mount(<CustomersConsoleStory />);
  await expect(
    component.getByRole('cell', { name: 'client@example.test', exact: true }),
  ).toBeVisible();
  await component.getByLabel(/Recherche exacte/u).fill('private@example.test');
  await component.getByRole('button', { name: 'Rechercher', exact: true }).click();
  await expect.poll(() => requests.length).toBe(2);
  expect(
    requests.every(
      (r) => r.method === 'POST' && !r.url.includes('private') && !r.url.includes('search='),
    ),
  ).toBe(true);
  expect(requests[1]?.body).toMatchObject({ search: 'private@example.test' });
});
test('B07 restricted Manager can request minimal export while Cashier capability stays denied', async ({
  page,
  mount,
}) => {
  let allowed = true;
  await page.route(customersApi, (route) =>
    route.fulfill({
      json: {
        ...detail,
        access: 'MINIMAL',
        profile: { ...profile, verifiedEmail: null },
        loyalty: null,
        consent: null,
        engagement: null,
      },
    }),
  );
  await page.route('**/audit/api/policy**', (route) =>
    route.fulfill(allowed ? { json: { canReadAudit: false } } : { status: 403, json: {} }),
  );
  const component = await mount(<CustomersConsoleStory membershipId={member} />);
  await expect(component.getByRole('link', { name: 'Préparer un export minimal' })).toBeVisible();
  await expect(component.getByText('client@example.test')).toHaveCount(0);
  allowed = false;
  await component.unmount();
  const cashier = await mount(<CustomersConsoleStory membershipId={member} />);
  await expect(cashier.getByText(/Profil minimal pour les opérations/u)).toBeVisible();
  await expect(cashier.getByRole('link', { name: 'Préparer un export minimal' })).toHaveCount(0);
});

type Page = Parameters<Parameters<typeof test>[2]>[0]['page'];
const gain = {
  activityId: '44444444-4444-4444-8444-444444444444',
  kind: 'VISIT',
  source: 'STAFF',
  storeId: '55555555-5555-4555-8555-555555555555',
  storeName: 'Café Atlas',
  occurredAt: at,
  unit: 'VISITS',
  earnedQuantity: '1',
  remainingQuantity: '1',
};
type PageRoute = Parameters<Parameters<Page['route']>[1]>[0];
const readDetail = async (route: PageRoute) => {
  const url = route.request().url();
  await route.fulfill({
    json: url.includes('/customer-360') ? detail : url.includes('/timeline') ? timeline : notes,
  });
};

test('the owner cancels a mistaken visit once, after a confirmation (FID-104)', async ({
  page,
  mount,
}) => {
  let remaining = '1';
  const sent: unknown[] = [];
  await page.route(customersApi, readDetail);
  await page.route(correctionsApi, async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({
        json: {
          items: [
            { ...gain, remainingQuantity: remaining },
            { ...gain, activityId: member, source: 'POS', kind: 'PURCHASE' },
          ],
        },
      });
      return;
    }
    sent.push(route.request().postDataJSON());
    remaining = '0';
    await route.fulfill({
      status: 201,
      json: { unit: 'VISITS', quantity: '1', balance: '3', available: '3', debt: '0' },
    });
  });
  const component = await mount(<CustomersConsoleStory membershipId={member} />);
  const section = component.getByRole('region', { name: 'Derniers passages' });
  await expect(section.getByText('À annuler depuis le logiciel de caisse.')).toBeVisible();
  await section.getByRole('button', { name: /^Annuler ce passage/u }).click();
  expect(sent).toHaveLength(0);
  await section.getByRole('button', { name: 'Garder ce passage' }).click();
  await section.getByRole('button', { name: /^Annuler ce passage/u }).click();
  await section.getByLabel('Motif').selectOption('Mauvais client');
  await section
    .getByRole('button', { name: 'Confirmer : retirer 1 passage' })
    .evaluate((button: HTMLButtonElement) => {
      button.click();
      button.click();
    });
  await expect(section.getByRole('status')).toHaveText(
    'Annulé : 1 passage. Nouveau solde : 3 passages.',
  );
  await expect(section.getByText(/· Annulé$/u)).toBeVisible();
  await expect(section.getByRole('button', { name: /^Annuler ce passage/u })).toHaveCount(0);
  expect(sent).toEqual([
    {
      tenantId: '11111111-1111-4111-8111-111111111111',
      activityId: gain.activityId,
      quantity: '1',
      reason: 'Mauvais client',
    },
  ]);
});

test('a refused or lost cancellation is explained and the list is read again', async ({
  page,
  mount,
}) => {
  let attempt = 0;
  await page.route(customersApi, readDetail);
  await page.route(correctionsApi, async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ json: { items: [gain] } });
      return;
    }
    attempt++;
    if (attempt === 1)
      await route.fulfill({ status: 409, json: { code: 'LOYALTY_FIFO_ACTIVE_HOLD_CONFLICT' } });
    else if (attempt === 2) await route.fulfill({ status: 503, json: {} });
    else
      await route.fulfill({
        status: 201,
        json: { unit: 'POINTS', quantity: '10', balance: '-4', available: '0', debt: '4' },
      });
  });
  const component = await mount(<CustomersConsoleStory membershipId={member} />);
  const section = component.getByRole('region', { name: 'Derniers passages' });
  const cancel = async () => {
    await section.getByRole('button', { name: /^Annuler ce passage/u }).click();
    await section.getByRole('button', { name: /^Confirmer/u }).click();
  };
  await cancel();
  await expect(section.getByRole('alert')).toContainText(
    'Une récompense de ce client est réservée',
  );
  await cancel();
  await expect(section.getByRole('alert')).toContainText('Résultat incertain');
  await cancel();
  await expect(section.getByRole('status')).toContainText('combleront d’abord 4 points');
});
