'use client';

import { useActionState } from 'react';
import {
  archiveRewardAction,
  createRewardAction,
  createRewardVersionAction,
  publishRewardVersionAction,
  updateRewardStockAction,
  updateRewardVersionAction,
  type RewardFormState,
} from './actions';

const initial: RewardFormState = { error: null, success: null, values: {} };

function Feedback({ state }: { state: RewardFormState }) {
  return state.error ? (
    <p role="alert">{state.error}</p>
  ) : state.success ? (
    <p role="status">{state.success}</p>
  ) : null;
}

export function CreateRewardVersionForm({ tenantId }: { tenantId: string }) {
  const [state, action, pending] = useActionState(createRewardVersionAction, initial);
  return (
    <form action={action}>
      <h2>Nouvelle version DRAFT</h2>
      <input type="hidden" name="tenantId" value={tenantId} />
      <label>
        Récompense <input required name="rewardId" defaultValue={state.values.rewardId} />
      </label>
      <label>
        Unité{' '}
        <select name="unit" defaultValue={state.values.unit ?? 'POINTS'}>
          <option>POINTS</option>
          <option>VISITS</option>
        </select>
      </label>
      <label>
        Coût{' '}
        <input
          required
          name="costUnits"
          inputMode="numeric"
          pattern="0|[1-9][0-9]*"
          defaultValue={state.values.costUnits ?? '0'}
        />
      </label>
      <label>
        Description <textarea required name="description" defaultValue={state.values.description} />
      </label>
      <label>
        Conditions <textarea name="conditionSummary" defaultValue={state.values.conditionSummary} />
      </label>
      <button disabled={pending} type="submit">
        {pending ? 'Création…' : 'Créer la version'}
      </button>
      <Feedback state={state} />
    </form>
  );
}

export function CreateRewardForm({ tenantId }: { tenantId: string }) {
  const [state, action, pending] = useActionState(createRewardAction, initial);
  return (
    <form action={action}>
      <h2>Nouvelle récompense</h2>
      <input type="hidden" name="tenantId" value={tenantId} />
      <label>
        Programme <input required name="programId" defaultValue={state.values.programId} />
      </label>
      <label>
        Nom <input required name="name" maxLength={120} defaultValue={state.values.name} />
      </label>
      <label>
        Unité{' '}
        <select name="unit" defaultValue={state.values.unit ?? 'POINTS'}>
          <option>POINTS</option>
          <option>VISITS</option>
        </select>
      </label>
      <label>
        Coût{' '}
        <input
          required
          name="costUnits"
          inputMode="numeric"
          pattern="0|[1-9][0-9]*"
          defaultValue={state.values.costUnits ?? '0'}
        />
      </label>
      <label>
        Description{' '}
        <textarea
          required
          name="description"
          maxLength={1000}
          defaultValue={state.values.description}
        />
      </label>
      <label>
        Conditions (vide = toujours){' '}
        <textarea
          name="conditionSummary"
          maxLength={500}
          defaultValue={state.values.conditionSummary}
        />
      </label>
      <button disabled={pending} type="submit">
        {pending ? 'Création…' : 'Créer le brouillon'}
      </button>
      <Feedback state={state} />
    </form>
  );
}

export function UpdateVersionForm({ tenantId }: { tenantId: string }) {
  const [state, action, pending] = useActionState(updateRewardVersionAction, initial);
  return (
    <form action={action}>
      <h2>Modifier un DRAFT</h2>
      <input type="hidden" name="tenantId" value={tenantId} />
      <label>
        Récompense <input required name="rewardId" defaultValue={state.values.rewardId} />
      </label>
      <label>
        Version <input required name="versionId" defaultValue={state.values.versionId} />
      </label>
      <label>
        Révision{' '}
        <input
          required
          name="revision"
          inputMode="numeric"
          defaultValue={state.values.revision ?? '1'}
        />
      </label>
      <label>
        Coût{' '}
        <input
          required
          name="costUnits"
          inputMode="numeric"
          defaultValue={state.values.costUnits ?? '0'}
        />
      </label>
      <label>
        Description <textarea required name="description" defaultValue={state.values.description} />
      </label>
      <label>
        Conditions <textarea name="conditionSummary" defaultValue={state.values.conditionSummary} />
      </label>
      <button disabled={pending} type="submit">
        {pending ? 'Enregistrement…' : 'Enregistrer'}
      </button>
      <Feedback state={state} />
    </form>
  );
}

export function UpdateStockForm({ tenantId }: { tenantId: string }) {
  const [state, action, pending] = useActionState(updateRewardStockAction, initial);
  return (
    <form action={action}>
      <h2>Stock par magasin</h2>
      <input type="hidden" name="tenantId" value={tenantId} />
      <label>
        Récompense <input required name="rewardId" defaultValue={state.values.rewardId} />
      </label>
      <label>
        Magasin <input required name="storeId" defaultValue={state.values.storeId} />
      </label>
      <label>
        Révision (0 si absent){' '}
        <input
          required
          name="revision"
          inputMode="numeric"
          defaultValue={state.values.revision ?? '0'}
        />
      </label>
      <label>
        Mode{' '}
        <select name="mode" defaultValue={state.values.mode ?? 'BOUNDED'}>
          <option>BOUNDED</option>
          <option>UNLIMITED</option>
        </select>
      </label>
      <label>
        Stock restant{' '}
        <input
          name="remainingQuantity"
          inputMode="numeric"
          defaultValue={state.values.remainingQuantity ?? '0'}
        />
      </label>
      <label>
        Motif <input name="reason" maxLength={500} defaultValue={state.values.reason} />
      </label>
      <button disabled={pending} type="submit">
        {pending ? 'Enregistrement…' : 'Mettre à jour'}
      </button>
      <Feedback state={state} />
    </form>
  );
}

export function PublishRewardVersionForm({ tenantId }: { tenantId: string }) {
  const [state, action, pending] = useActionState(publishRewardVersionAction, initial);
  return (
    <form action={action}>
      <h2>Publier une version</h2>
      <input type="hidden" name="tenantId" value={tenantId} />
      <label>
        Récompense <input required name="rewardId" defaultValue={state.values.rewardId} />
      </label>
      <label>
        Version <input required name="versionId" defaultValue={state.values.versionId} />
      </label>
      <label>
        Numéro publié actuel (0 si aucun){' '}
        <input
          required
          name="publishedVersion"
          inputMode="numeric"
          pattern="0|[1-9][0-9]*"
          defaultValue={state.values.publishedVersion ?? '0'}
        />
      </label>
      <button disabled={pending} type="submit">
        {pending ? 'Publication…' : 'Publier'}
      </button>
      <Feedback state={state} />
    </form>
  );
}

export function ArchiveRewardForm({ tenantId }: { tenantId: string }) {
  const [state, action, pending] = useActionState(archiveRewardAction, initial);
  return (
    <form action={action}>
      <h2>Archiver une récompense</h2>
      <input type="hidden" name="tenantId" value={tenantId} />
      <label>
        Récompense <input required name="rewardId" defaultValue={state.values.rewardId} />
      </label>
      <label>
        Révision{' '}
        <input
          required
          name="revision"
          inputMode="numeric"
          pattern="[1-9][0-9]*"
          defaultValue={state.values.revision ?? '1'}
        />
      </label>
      <button disabled={pending} type="submit">
        {pending ? 'Archivage…' : 'Archiver'}
      </button>
      <Feedback state={state} />
    </form>
  );
}
