'use client';

import { useActionState } from 'react';
import { fulfillRedemptionAction, type FulfillmentFormState } from './actions';

const initialState: FulfillmentFormState = {
  error: null,
  success: null,
  values: {},
};

export function FulfillmentForm({ operationKey }: { operationKey: string }) {
  const [state, action, pending] = useActionState(fulfillRedemptionAction, initialState);
  return (
    <form action={action} aria-label="Valider un avantage en magasin">
      <input
        type="hidden"
        name="idempotencyKey"
        value={state.values.idempotencyKey ?? operationKey}
      />
      <label>
        Tenant
        <input required name="tenantId" defaultValue={state.values.tenantId ?? ''} />
      </label>
      <label>
        Magasin
        <input required name="storeId" defaultValue={state.values.storeId ?? ''} />
      </label>
      <label>
        Code de remise
        <input
          required
          autoComplete="off"
          name="nonce"
          pattern="[A-Za-z0-9_-]{32}"
          defaultValue={state.values.nonce ?? ''}
        />
      </label>
      <button disabled={pending} type="submit">
        {pending ? 'Validation…' : 'Valider la remise'}
      </button>
      {state.error ? <p role="alert">{state.error}</p> : null}
      {state.success ? <p role="status">{state.success}</p> : null}
    </form>
  );
}
