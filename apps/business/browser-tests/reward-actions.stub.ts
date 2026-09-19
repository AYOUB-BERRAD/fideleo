export interface RewardFormState {
  error: string | null;
  success: string | null;
  values: Record<string, string>;
}

declare global {
  interface Window {
    rewardSubmissions?: Array<{ kind: string; values: Record<string, string> }>;
  }
}

function record(kind: string, form: FormData): RewardFormState {
  const values = Object.fromEntries(
    [...form.entries()].map(([key, value]) => [key, String(value)]),
  );
  window.rewardSubmissions ??= [];
  window.rewardSubmissions.push({ kind, values });
  return {
    error: null,
    success: 'Modification enregistrée.',
    values: { idempotencyKey: `${kind}-next` },
  };
}

export async function createRewardAction(_state: RewardFormState, form: FormData) {
  return record('create', form);
}

export async function updateRewardVersionAction(_state: RewardFormState, form: FormData) {
  return record('update', form);
}

export async function publishRewardVersionAction(_state: RewardFormState, form: FormData) {
  return record('publish', form);
}

export async function updateRewardStockAction(_state: RewardFormState, form: FormData) {
  return record('stock', form);
}

export async function createRewardVersionAction(_state: RewardFormState, form: FormData) {
  return record('version', form);
}

export async function archiveRewardAction(_state: RewardFormState, form: FormData) {
  return record('archive', form);
}
