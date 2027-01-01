import type { CreateStoreRequest } from '@fideleo/contracts';
import { NextResponse } from 'next/server';
import { isUuid, jsonObject, ownerApiRequest } from '../../caisses/api/owner';
import { openUnlimitedRewards } from './reward-stock';
import { storeCode } from './store-code';

/** Ajouter ou renommer un magasin (FID-110), toujours avec la session WorkOS du propriétaire. */
const messages: Record<string, string> = {
  STORE_VERSION_CONFLICT: 'Ce magasin vient d’être modifié ailleurs. Réessayez.',
  STORE_NOT_FOUND: 'Magasin introuvable.',
  TENANT_NOT_OPERATIONAL: 'Le commerce est suspendu.',
  ONBOARDING_PUBLICATION_IN_PROGRESS: 'La carte est en cours de publication. Réessayez.',
  STAFF_ACCESS_DENIED: 'Seul le propriétaire gère les magasins.',
};

const closedWeek: CreateStoreRequest['hours'] = {
  monday: [],
  tuesday: [],
  wednesday: [],
  thursday: [],
  friday: [],
  saturday: [],
  sunday: [],
};

function storeName(value: unknown): string | null {
  const name = typeof value === 'string' ? value.trim() : '';
  return name.length >= 1 && name.length <= 120 ? name : null;
}

function invalid(): NextResponse {
  return NextResponse.json(
    { code: 'VALIDATION_FAILED', detail: 'Donnez un nom au magasin (120 caractères au plus).' },
    { status: 422 },
  );
}

async function answer(
  response: NextResponse,
  complete?: (storeId: string) => Promise<object>,
): Promise<NextResponse> {
  const payload = (await response.json().catch(() => null)) as {
    id?: string;
    name?: string;
    code?: string;
  } | null;
  if (!response.ok || !payload?.id) {
    const code = payload?.code ?? 'UNAVAILABLE';
    return NextResponse.json(
      { code, detail: messages[code] ?? 'Enregistrement impossible. Réessayez dans un instant.' },
      { status: response.ok ? 503 : response.status },
    );
  }
  return NextResponse.json(
    { storeId: payload.id, storeName: payload.name, ...(await complete?.(payload.id)) },
    { headers: { 'cache-control': 'no-store' } },
  );
}

export async function POST(request: Request) {
  const input = await jsonObject(request);
  const name = storeName(input.name);
  const tenantId = input.tenantId;
  if (!isUuid(tenantId) || !name) return invalid();
  return answer(
    await ownerApiRequest(`/tenants/${tenantId}/stores`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name,
        code: storeCode(name),
        timezone: 'Africa/Casablanca',
        // Sans horaire saisi, l'annuaire affiche « Horaires non renseignés ».
        hours: closedWeek,
      } satisfies Omit<CreateStoreRequest, 'brandConfiguration'>),
    }),
    // Le magasin existe déjà : un stock non repris se saisit à la main, il n'annule pas l'ajout.
    async (storeId) => ({
      rewardsToSet: await openUnlimitedRewards(tenantId, storeId).catch(() => true),
    }),
  );
}

export async function PATCH(request: Request) {
  const input = await jsonObject(request);
  const name = storeName(input.name);
  if (!isUuid(input.tenantId) || !isUuid(input.storeId) || !name) return invalid();
  const path = `/tenants/${input.tenantId}/stores/${input.storeId}`;
  const current = await ownerApiRequest(path);
  const version = current.headers.get('etag');
  if (!current.ok || !version) return answer(current);
  return answer(
    await ownerApiRequest(path, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'if-match': version },
      body: JSON.stringify({ name }),
    }),
  );
}
