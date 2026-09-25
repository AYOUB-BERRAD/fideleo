import { expect, test } from '@playwright/experimental-ct-react';
import type {
  MerchantOnboardingDraft,
  MerchantOnboardingResponse,
  OnboardingReadinessResponse,
} from '@fideleo/contracts';
import { MerchantOnboardingWizard, type OnboardingTransport } from '../app/onboarding/wizard';

const tenantId = '10000000-0000-4000-8000-000000000074';
const onboardingId = '74000000-0000-4000-8000-000000000001';
const contextTransport = {
  contexts: async () => ({
    contexts: [
      {
        tenantId,
        tenantName: 'Maison FID-74',
        staffMembershipId: '74000000-0000-4000-8000-000000000002',
        role: 'OWNER' as const,
        stores: [],
      },
    ],
  }),
};

function draft(): MerchantOnboardingDraft {
  return {};
}

function value(
  version: number,
  currentStep: MerchantOnboardingResponse['currentStep'],
  currentDraft: MerchantOnboardingDraft,
  resources: Partial<MerchantOnboardingResponse['resources']> = {},
): MerchantOnboardingResponse {
  return {
    id: onboardingId,
    tenantId,
    status: 'DRAFT',
    currentStep,
    publicationStep: 'NONE',
    version: String(version),
    draft: currentDraft,
    resources: {
      storeId: null,
      programId: null,
      programVersionId: null,
      rewardId: null,
      rewardVersionId: null,
      ...resources,
    },
    startedAt: '2026-09-25T10:00:00.000Z',
    updatedAt: '2026-09-25T10:00:00.000Z',
    completedAt: null,
  };
}

function transport(initial?: MerchantOnboardingResponse) {
  let current = initial ?? value(1, 'BRAND', draft());
  let started = Boolean(initial);
  let publishes = 0;
  const ready: OnboardingReadinessResponse = {
    ready: true,
    checks: [
      { code: 'TENANT_OPERATIONAL', status: 'PASS', detail: 'Enseigne active.' },
      { code: 'OWNER_AUTHORIZED', status: 'PASS', detail: 'Owner actif.' },
      { code: 'STORE_OPERATIONAL', status: 'PASS', detail: 'Magasin actif.' },
      { code: 'PROGRAM_DRAFT_VALID', status: 'PASS', detail: 'Programme valide.' },
      { code: 'PROGRAM_PREVIEW_VALID', status: 'PASS', detail: 'Preview valide.' },
      { code: 'PROGRAM_RULE_CONFIGURED', status: 'PASS', detail: 'Règle configurée.' },
      { code: 'REWARD_DRAFT_VALID', status: 'PASS', detail: 'Avantage valide.' },
      { code: 'REWARD_UNIT_MATCHES', status: 'PASS', detail: 'Unité cohérente.' },
      { code: 'REWARD_STOCK_CONFIGURED', status: 'PASS', detail: 'Stock configuré.' },
    ],
  };
  const result = () => ({ value: current, etag: `"${current.version}"` });
  const api: OnboardingTransport = {
    load: async () => {
      if (!started) throw new Error('not found');
      return result();
    },
    start: async () => {
      started = true;
      return result();
    },
    save: async (_tenant, _id, _etag, step, nextDraft) => {
      current = {
        ...current,
        currentStep: step,
        draft: nextDraft,
        version: String(Number(current.version) + 1),
      };
      return result();
    },
    materialize: async (_tenant, _id, _etag, kind) => {
      current = {
        ...current,
        version: String(Number(current.version) + 1),
        resources: {
          ...current.resources,
          ...(kind === 'store' ? { storeId: '74000000-0000-4000-8000-000000000010' } : {}),
          ...(kind === 'program'
            ? {
                programId: '74000000-0000-4000-8000-000000000020',
                programVersionId: '74000000-0000-4000-8000-000000000021',
              }
            : {}),
          ...(kind === 'reward'
            ? {
                rewardId: '74000000-0000-4000-8000-000000000030',
                rewardVersionId: '74000000-0000-4000-8000-000000000031',
              }
            : {}),
        },
      };
      return result();
    },
    preview: async () => ({ mode: 'POINTS', units: 10, explanations: [] }),
    readiness: async () => ready,
    publish: async () => {
      publishes += 1;
      current = {
        ...current,
        status: 'COMPLETED',
        publicationStep: 'COMPLETED',
        version: String(Number(current.version) + 3),
        completedAt: '2026-09-25T10:08:00.000Z',
      };
      return result();
    },
  };
  return { api, publishes: () => publishes, current: () => current };
}

test('Owner completes the six-step responsive wizard with explicit publication', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const fake = transport();
  const component = await mount(
    <MerchantOnboardingWizard transport={fake.api} contextTransport={contextTransport} />,
  );
  await expect(component.getByRole('heading', { name: 'Enseigne' })).toBeVisible();
  await component.getByRole('button', { name: 'Sauvegarder et continuer' }).click();
  await component.getByLabel('Nom du magasin').fill('Centre');
  await component.getByLabel('Code magasin').fill('centre');
  await component.getByRole('button', { name: 'Sauvegarder et continuer' }).click();
  await expect(component.getByRole('heading', { name: 'Programme' })).toBeVisible();
  await component.getByRole('button', { name: 'Sauvegarder et continuer' }).click();
  await component.getByLabel('Nom de l’avantage').fill('Café offert');
  await component.getByLabel('Description').fill('Un café offert au premier magasin.');
  await component.getByLabel('Disponibilité du premier magasin').selectOption('BOUNDED');
  await component.getByLabel('Quantité disponible').fill('20');
  await component.getByRole('button', { name: 'Sauvegarder et continuer' }).click();
  await expect(component.getByText(/Aucune invitation Staff réelle/u)).toBeVisible();
  await component.getByLabel('Configurer l’équipe plus tard').check();
  await component.getByRole('button', { name: 'Sauvegarder et continuer' }).click();
  const publish = component.getByRole('button', { name: 'Publier mon programme' });
  await expect(publish).toBeDisabled();
  expect(fake.publishes()).toBe(0);
  await component.getByLabel(/Je confirme la publication/u).check();
  await publish.click();
  await expect(component.getByRole('heading', { name: 'Configuration publiée' })).toBeVisible();
  expect(fake.publishes()).toBe(1);
  expect(fake.current().draft.teamDeferred).toBe(true);
  expect(fake.current().resources.storeId).toBeTruthy();
});

test('server resume restores fields and a failed save retains keyboard-entered input', async ({
  mount,
  page,
}) => {
  const resumedDraft: MerchantOnboardingDraft = {
    brand: { primaryColor: '#112233' },
    store: {
      name: 'Magasin repris',
      code: 'repris',
      timezone: 'Africa/Nouakchott',
      hours: {
        monday: [],
        tuesday: [],
        wednesday: [],
        thursday: [],
        friday: [],
        saturday: [],
        sunday: [],
      },
    },
  };
  const fake = transport(
    value(5, 'STORE', resumedDraft, { storeId: '74000000-0000-4000-8000-000000000010' }),
  );
  fake.api.save = async () => {
    throw new Error('Réseau indisponible');
  };
  const component = await mount(
    <MerchantOnboardingWizard transport={fake.api} contextTransport={contextTransport} />,
  );
  const name = component.getByLabel('Nom du magasin');
  await expect(name).toHaveValue('Magasin repris');
  await name.focus();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('Saisie conservée');
  await page.keyboard.press('Tab');
  await component.getByRole('button', { name: 'Sauvegarder et continuer' }).press('Enter');
  await expect(component.getByText(/Vos saisies sont conservées/u)).toBeVisible();
  await expect(name).toHaveValue('Saisie conservée');
  await expect(component.getByLabel('Code magasin')).toBeDisabled();
});

test('automatic context revalidation removes onboarding actions after Owner revocation', async ({
  mount,
}) => {
  let authorized = true;
  const revocableContexts = {
    contexts: async () => ({
      contexts: authorized ? (await contextTransport.contexts()).contexts : [],
    }),
  };
  const fake = transport();
  const component = await mount(
    <MerchantOnboardingWizard
      transport={fake.api}
      contextTransport={revocableContexts}
      revalidationMs={20}
    />,
  );
  await expect(component.getByRole('heading', { name: 'Enseigne' })).toBeVisible();
  authorized = false;
  await expect(component.getByText('Onboarding réservé aux Owners')).toBeVisible();
  await expect(component.getByRole('button', { name: 'Sauvegarder et continuer' })).toHaveCount(0);
});
