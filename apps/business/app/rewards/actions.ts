'use server';

import { randomUUID } from 'node:crypto';
import { withAuth } from '@workos-inc/authkit-nextjs';
import { revalidatePath } from 'next/cache';

export interface RewardFormState {
  error: string | null;
  success: string | null;
  values: Record<string, string>;
}

function newRewardOperationKey(): string {
  return randomUUID();
}

const apiBase = process.env.FIDELEO_API_URL ?? 'http://127.0.0.1:3001/v1';

function values(form: FormData): Record<string, string> {
  return Object.fromEntries([...form.entries()].map(([key, value]) => [key, String(value)]));
}

async function command(
  path: string,
  method: 'POST' | 'PATCH' | 'PUT',
  form: FormData,
  body: unknown,
  ifMatch?: string,
): Promise<RewardFormState> {
  const current = values(form);
  const operationKey =
    current.operationIntent === 'NEW' || !current.idempotencyKey
      ? newRewardOperationKey()
      : current.idempotencyKey;
  const preserved: Record<string, string> = { ...current, idempotencyKey: operationKey };
  delete preserved.operationIntent;
  try {
    const { accessToken } = await withAuth({ ensureSignedIn: true });
    const response = await fetch(`${apiBase}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': 'application/json',
        'x-tenant-id': current.tenantId ?? '',
        'idempotency-key': operationKey,
        ...(ifMatch ? { 'if-match': ifMatch } : {}),
      },
      body: JSON.stringify(body),
      cache: 'no-store',
    });
    if (!response.ok) {
      const detail = (await response.json().catch(() => null)) as {
        code?: string;
        detail?: string;
      } | null;
      return {
        error: detail?.detail ?? detail?.code ?? `Erreur HTTP ${response.status}.`,
        success: null,
        values: preserved,
      };
    }
    revalidatePath('/rewards');
    return {
      error: null,
      success: 'Modification enregistrée.',
      values: { idempotencyKey: newRewardOperationKey() },
    };
  } catch {
    return {
      error: 'Le service catalogue est indisponible. Les saisies sont conservées.',
      success: null,
      values: preserved,
    };
  }
}

export async function createRewardAction(
  _previous: RewardFormState,
  form: FormData,
): Promise<RewardFormState> {
  const current = values(form);
  return command('/business/rewards', 'POST', form, {
    programId: current.programId,
    name: current.name,
    unit: current.unit,
    description: current.description,
    costUnits: current.costUnits,
    conditions: current.conditionSummary
      ? { kind: 'TERMS', summary: current.conditionSummary }
      : { kind: 'ALWAYS' },
  });
}

export async function createRewardVersionAction(
  _previous: RewardFormState,
  form: FormData,
): Promise<RewardFormState> {
  const current = values(form);
  return command(`/business/rewards/${current.rewardId}/versions`, 'POST', form, {
    unit: current.unit,
    description: current.description,
    costUnits: current.costUnits,
    conditions: current.conditionSummary
      ? { kind: 'TERMS', summary: current.conditionSummary }
      : { kind: 'ALWAYS' },
  });
}

export async function updateRewardVersionAction(
  _previous: RewardFormState,
  form: FormData,
): Promise<RewardFormState> {
  const current = values(form);
  return command(
    `/business/rewards/${current.rewardId}/versions/${current.versionId}`,
    'PATCH',
    form,
    {
      description: current.description,
      costUnits: current.costUnits,
      conditions: current.conditionSummary
        ? { kind: 'TERMS', summary: current.conditionSummary }
        : { kind: 'ALWAYS' },
    },
    `"version-${current.revision}"`,
  );
}

export async function updateRewardStockAction(
  _previous: RewardFormState,
  form: FormData,
): Promise<RewardFormState> {
  const current = values(form);
  const mode = current.mode === 'UNLIMITED' ? 'UNLIMITED' : 'BOUNDED';
  return command(
    `/business/rewards/${current.rewardId}/stores/${current.storeId}/stock`,
    'PUT',
    form,
    mode === 'UNLIMITED'
      ? { mode, reason: current.reason || null }
      : { mode, remainingQuantity: current.remainingQuantity, reason: current.reason || null },
    `"stock-${current.revision || '0'}"`,
  );
}

export async function publishRewardVersionAction(
  _previous: RewardFormState,
  form: FormData,
): Promise<RewardFormState> {
  const current = values(form);
  return command(
    `/business/rewards/${current.rewardId}/versions/${current.versionId}/publication`,
    'POST',
    form,
    {},
    `"published-${current.publishedVersion ?? '0'}"`,
  );
}

export async function archiveRewardAction(
  _previous: RewardFormState,
  form: FormData,
): Promise<RewardFormState> {
  const current = values(form);
  return command(
    `/business/rewards/${current.rewardId}/archive`,
    'POST',
    form,
    {},
    `"reward-${current.revision}"`,
  );
}
