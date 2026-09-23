'use server';

import { randomUUID } from 'node:crypto';
import { withAuth } from '@workos-inc/authkit-nextjs';

export interface FulfillmentFormState {
  error: string | null;
  success: string | null;
  values: Record<string, string>;
}

const apiBase = process.env.FIDELEO_API_URL ?? 'http://127.0.0.1:3001/v1';

export async function fulfillRedemptionAction(
  _previous: FulfillmentFormState,
  form: FormData,
): Promise<FulfillmentFormState> {
  const values = Object.fromEntries(
    [...form.entries()].map(([name, value]) => [name, String(value)]),
  );
  const idempotencyKey = values.idempotencyKey || randomUUID();
  const preserved = { ...values, idempotencyKey };
  try {
    const { accessToken } = await withAuth({ ensureSignedIn: true });
    const response = await fetch(
      `${apiBase}/tenants/${values.tenantId}/stores/${values.storeId}/redemptions/fulfillment`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
          'idempotency-key': idempotencyKey,
        },
        body: JSON.stringify({ nonce: values.nonce }),
        cache: 'no-store',
      },
    );
    const payload = (await response.json().catch(() => null)) as {
      redemptionId?: string;
      status?: string;
      redemptionState?: string;
      detail?: string;
      code?: string;
    } | null;
    if (!response.ok) {
      return {
        error: payload?.detail ?? payload?.code ?? `Erreur HTTP ${response.status}.`,
        success: null,
        values: preserved,
      };
    }
    return {
      error: null,
      success: `Avantage validé (${payload?.redemptionState ?? payload?.status ?? 'FULFILLED'}).`,
      values: {
        tenantId: values.tenantId ?? '',
        storeId: values.storeId ?? '',
        nonce: '',
        idempotencyKey: randomUUID(),
      },
    };
  } catch {
    return {
      error: 'Validation incertaine. Réessayez avec le même code et la même intention.',
      success: null,
      values: preserved,
    };
  }
}
