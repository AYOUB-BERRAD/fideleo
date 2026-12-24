import type {
  DirectorySettings,
  DirectoryStoreInput,
  MerchantOnboardingResponse,
  MerchantSignupResponse,
  PendingMerchantSignupsResponse,
} from '@fideleo/contracts';
import { signupApi, type ProblemBody } from './api';
import {
  cardDraft,
  posterLine,
  storeDraft,
  type BusinessForm,
  type CardForm,
  type PublicationForm,
} from './signup';

/** Erreur montrée telle quelle à la personne qui s'inscrit. */
export class SignupFlowError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'SignupFlowError';
  }
}

interface OperationContextsBody {
  contexts?: Array<{ tenantId: string; tenantName: string; role: string }>;
}

function fail(status: number, fallback: string): never {
  if (status === 422) throw new SignupFlowError(422, 'Vérifie les informations saisies.');
  if (status === 401) throw new SignupFlowError(401, 'Ta session a expiré, reconnecte-toi.');
  throw new SignupFlowError(status >= 500 ? 503 : status, fallback);
}

export interface SignupSituation {
  /** Enseignes créées par l'inscription mais encore sans magasin. */
  pending: PendingMerchantSignupsResponse['items'];
  /** Enseignes dont la personne est déjà Owner, avec au moins un magasin. */
  owned: Array<{ tenantId: string; tenantName: string }>;
}

export async function readSituation(): Promise<SignupSituation> {
  const [pending, contexts] = await Promise.all([
    signupApi<PendingMerchantSignupsResponse & ProblemBody>('/business/signup'),
    signupApi<OperationContextsBody & ProblemBody>('/business/operation-contexts'),
  ]);
  if (!pending.ok) fail(pending.status, 'Inscription indisponible pour le moment.');
  if (!contexts.ok) fail(contexts.status, 'Inscription indisponible pour le moment.');
  const owned = new Map<string, string>();
  for (const context of contexts.body.contexts ?? [])
    if (context.role === 'OWNER') owned.set(context.tenantId, context.tenantName);
  return {
    pending: pending.body.items,
    owned: [...owned].map(([tenantId, tenantName]) => ({ tenantId, tenantName })),
  };
}

export async function readOnboarding(tenantId: string) {
  const result = await signupApi<MerchantOnboardingResponse & ProblemBody>('/business/onboarding', {
    method: 'POST',
    tenantId,
    body: {},
  });
  if (!result.ok) fail(result.status, 'Impossible de reprendre ton inscription.');
  return { onboarding: result.body as MerchantOnboardingResponse, etag: result.etag };
}

/**
 * Écran 2 : crée l'enseigne (ou reprend celle qui attend son magasin), puis le magasin principal
 * par l'onboarding existant. Rejouable sans doublon : chaque étape relit l'état serveur.
 */
export async function createBusiness(form: BusinessForm): Promise<{ tenantId: string }> {
  const situation = await readSituation();
  let tenantId = situation.pending[0]?.tenantId ?? null;
  let businessName = situation.pending[0]?.tenantName ?? form.businessName;
  if (!tenantId) {
    const created = await signupApi<MerchantSignupResponse & ProblemBody>('/business/signup', {
      method: 'POST',
      body: form,
    });
    if (!created.ok) fail(created.status, 'Impossible de créer ton espace.');
    tenantId = created.body.tenantId;
    businessName = created.body.tenantName;
  }
  let { onboarding, etag } = await readOnboarding(tenantId);
  if (!onboarding.resources.storeId) {
    const saved = await signupApi<MerchantOnboardingResponse & ProblemBody>(
      `/business/onboarding/${onboarding.id}`,
      {
        method: 'PATCH',
        tenantId,
        ifMatch: etag,
        body: { currentStep: 'PROGRAM', draft: storeDraft(onboarding.draft, businessName) },
      },
    );
    if (!saved.ok) fail(saved.status, 'Impossible d’enregistrer ton commerce.');
    ({ etag } = saved);
    onboarding = saved.body as MerchantOnboardingResponse;
  }
  const store = await signupApi<MerchantOnboardingResponse & ProblemBody>(
    `/business/onboarding/${onboarding.id}/store`,
    { method: 'POST', tenantId, ifMatch: etag, body: {} },
  );
  if (!store.ok) fail(store.status, 'Impossible d’ouvrir ton magasin.');
  return { tenantId };
}

/** Écran 3 : programme, récompense et publication, par les routes d'onboarding existantes. */
export async function publishCard(
  tenantId: string,
  card: CardForm,
): Promise<{ storeId: string | null }> {
  let { onboarding, etag } = await readOnboarding(tenantId);
  if (onboarding.status === 'COMPLETED') return { storeId: onboarding.resources.storeId };
  const saved = await signupApi<MerchantOnboardingResponse & ProblemBody>(
    `/business/onboarding/${onboarding.id}`,
    {
      method: 'PATCH',
      tenantId,
      ifMatch: etag,
      body: { currentStep: 'REVIEW', draft: cardDraft(onboarding.draft, card) },
    },
  );
  if (!saved.ok) fail(saved.status, 'Impossible d’enregistrer ta carte.');
  etag = saved.etag;
  onboarding = saved.body as MerchantOnboardingResponse;
  for (const kind of ['store', 'program', 'reward'] as const) {
    const step = await signupApi<MerchantOnboardingResponse & ProblemBody>(
      `/business/onboarding/${onboarding.id}/${kind}`,
      { method: 'POST', tenantId, ifMatch: etag, body: {} },
    );
    if (!step.ok) fail(step.status, 'Impossible de préparer ta carte.');
    etag = step.etag;
    onboarding = step.body as MerchantOnboardingResponse;
  }
  const published = await signupApi<MerchantOnboardingResponse & ProblemBody>(
    `/business/onboarding/${onboarding.id}/publication`,
    { method: 'POST', tenantId, ifMatch: etag, body: { confirmed: true } },
  );
  if (!published.ok) fail(published.status, 'Impossible de mettre ta carte en ligne.');
  return { storeId: (published.body as MerchantOnboardingResponse).resources.storeId };
}

async function readDirectory(tenantId: string): Promise<DirectorySettings> {
  const result = await signupApi<DirectorySettings & ProblemBody>(
    `/tenants/${tenantId}/directory`,
    {
      tenantId,
    },
  );
  if (!result.ok) fail(result.status, 'Impossible de lire la publication de ta carte.');
  return result.body;
}

/** La page /join du QR n'existe que si l'enseigne ET le magasin sont publiés (FID-73). */
export async function isCardOnline(tenantId: string, storeId: string): Promise<boolean> {
  const directory = await readDirectory(tenantId);
  const store = directory.stores.find((item) => item.id === storeId);
  return directory.published && store?.publication?.published === true;
}

/**
 * Écran 4 : publie la fiche du magasin puis l'enseigne, avec les routes de l'annuaire existantes.
 * Rejouable : chaque étape déjà faite est relue avec sa version courante.
 */
export async function putCardOnline(tenantId: string, form: PublicationForm): Promise<void> {
  const { onboarding } = await readOnboarding(tenantId);
  const storeId = onboarding.resources.storeId;
  if (onboarding.status !== 'COMPLETED' || !storeId)
    throw new SignupFlowError(409, 'Termine d’abord ta carte.');
  const directory = await readDirectory(tenantId);
  const store = directory.stores.find((item) => item.id === storeId);
  if (!store) throw new SignupFlowError(409, 'Ton magasin est introuvable.');
  const current = store.publication;
  const publication: DirectoryStoreInput = {
    published: true,
    category: form.category,
    city: form.city,
    address: form.address,
    benefits: current?.benefits ?? (posterLine(onboarding.draft) || 'Programme de fidélité'),
    latitude: current?.latitude ?? null,
    longitude: current?.longitude ?? null,
    visibility: current?.visibility ?? 'ALWAYS',
  };
  const savedStore = await signupApi<ProblemBody>(
    `/tenants/${tenantId}/directory/stores/${storeId}`,
    { method: 'PUT', tenantId, body: { version: store.version, publication } },
  );
  if (!savedStore.ok) fail(savedStore.status, 'Impossible de mettre ta carte en ligne.');
  if (directory.published) return;
  const savedTenant = await signupApi<ProblemBody>(`/tenants/${tenantId}/directory`, {
    method: 'PUT',
    tenantId,
    body: { version: directory.version, published: true },
  });
  if (!savedTenant.ok) fail(savedTenant.status, 'Impossible de mettre ta carte en ligne.');
}
