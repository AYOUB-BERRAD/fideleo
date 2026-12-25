'use client';

import { useActionState, useState } from 'react';
import {
  archiveRewardAction,
  createRewardAction,
  createRewardVersionAction,
  publishRewardVersionAction,
  updateRewardStockAction,
  updateRewardVersionAction,
  type RewardFormState,
} from './actions';

export interface RewardProgramOption {
  id: string;
  name: string;
  unit: 'POINTS' | 'VISITS';
}

export interface RewardStoreOption {
  id: string;
  name: string;
}

export interface RewardVersionInput {
  id: string;
  unit: 'POINTS' | 'VISITS';
  description: string;
  costUnits: string;
  conditions: { kind: 'ALWAYS' } | { kind: 'TERMS'; summary: string };
  revision: string;
}

export interface RewardStockInput {
  mode: 'BOUNDED' | 'UNLIMITED';
  remainingQuantity: string | null;
  revision: string;
}

export function RewardPagination({
  tenantId,
  cursor,
  trail,
  nextCursor,
}: {
  tenantId: string;
  cursor?: string;
  trail: string[];
  nextCursor: string | null;
}) {
  const href = (target?: string, targetTrail: string[] = []) => {
    const query = new URLSearchParams({ tenantId });
    if (target) query.set('cursor', target);
    if (targetTrail.length > 0) query.set('cursorTrail', targetTrail.join(','));
    return `/rewards?${query}`;
  };
  const previousTrail = trail.slice(0, -1);
  const previousCursor = trail.at(-1) || undefined;
  return (
    <nav aria-label="Pagination du catalogue">
      {cursor ? <a href={href(previousCursor, previousTrail)}>Page précédente</a> : null}{' '}
      {nextCursor ? <a href={href(nextCursor, [...trail, cursor ?? ''])}>Page suivante</a> : null}
    </nav>
  );
}

/** Nom courant de l'unité d'un programme. */
export function unitLabel(unit: 'POINTS' | 'VISITS'): string {
  return unit === 'POINTS' ? 'points' : 'visites';
}

function initial(operationKey: string): RewardFormState {
  return { error: null, success: null, values: { idempotencyKey: operationKey } };
}

function OperationFields({
  state,
  operationKey,
}: {
  state: RewardFormState;
  operationKey: string;
}) {
  return (
    <>
      <input
        type="hidden"
        name="idempotencyKey"
        value={state.values.idempotencyKey ?? operationKey}
        readOnly
      />
      {state.error ? (
        <button type="submit" name="operationIntent" value="NEW">
          Recommencer comme une nouvelle demande
        </button>
      ) : null}
    </>
  );
}

function Feedback({ state }: { state: RewardFormState }) {
  return state.error ? (
    <p role="alert">{state.error}</p>
  ) : state.success ? (
    <p role="status">{state.success}</p>
  ) : null;
}

function conditionSummary(version: RewardVersionInput): string {
  return version.conditions.kind === 'TERMS' ? version.conditions.summary : '';
}

export function CreateRewardForm({
  tenantId,
  programs,
  operationKey,
}: {
  tenantId: string;
  programs: RewardProgramOption[];
  operationKey: string;
}) {
  const [state, action, pending] = useActionState(createRewardAction, initial(operationKey));
  const [programId, setProgramId] = useState(state.values.programId ?? programs[0]?.id ?? '');
  // L'unité est celle du programme : une récompense en points sur une carte à tampons est refusée.
  const unit = programs.find((program) => program.id === programId)?.unit ?? 'POINTS';
  return (
    <form action={action} aria-label="Créer une récompense">
      <p className="page-header__eyebrow">Création</p>
      <h2 id="new-reward-title">Nouvelle récompense</h2>
      <input type="hidden" name="tenantId" value={tenantId} />
      <input type="hidden" name="unit" value={unit} />
      <OperationFields state={state} operationKey={operationKey} />
      <label>
        Programme{' '}
        <select
          required
          name="programId"
          value={programId}
          onChange={(event) => setProgramId(event.target.value)}
        >
          {programs.map((program) => (
            <option key={program.id} value={program.id}>
              {program.name} ({unitLabel(program.unit)})
            </option>
          ))}
        </select>
      </label>
      <label>
        Nom <input required name="name" maxLength={120} defaultValue={state.values.name} />
      </label>
      <label>
        Coût en {unitLabel(unit)}{' '}
        <input
          required
          name="costUnits"
          inputMode="numeric"
          pattern="0|[1-9][0-9]*"
          defaultValue={state.values.costUnits ?? '10'}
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
      <button disabled={pending || programs.length === 0} type="submit">
        {pending ? 'Création…' : 'Créer le brouillon'}
      </button>
      {programs.length === 0 ? <p role="alert">Aucun programme publié disponible.</p> : null}
      <Feedback state={state} />
    </form>
  );
}

export function UpdateVersionForm({
  tenantId,
  rewardId,
  rewardName,
  version,
  operationKey,
}: {
  tenantId: string;
  rewardId: string;
  rewardName: string;
  version: RewardVersionInput;
  operationKey: string;
}) {
  const [state, action, pending] = useActionState(updateRewardVersionAction, initial(operationKey));
  return (
    <form action={action} aria-label={`Modifier le brouillon de ${rewardName}`}>
      <h3>Modifier le brouillon</h3>
      <p>{rewardName}</p>
      <input type="hidden" name="tenantId" value={tenantId} />
      <input type="hidden" name="rewardId" value={rewardId} />
      <input type="hidden" name="versionId" value={version.id} />
      <input type="hidden" name="revision" value={version.revision} />
      <OperationFields state={state} operationKey={operationKey} />
      <label>
        Coût{' '}
        <input
          required
          name="costUnits"
          inputMode="numeric"
          pattern="0|[1-9][0-9]*"
          defaultValue={state.values.costUnits ?? version.costUnits}
        />
      </label>
      <label>
        Description{' '}
        <textarea
          required
          name="description"
          defaultValue={state.values.description ?? version.description}
        />
      </label>
      <label>
        Conditions{' '}
        <textarea
          name="conditionSummary"
          defaultValue={state.values.conditionSummary ?? conditionSummary(version)}
        />
      </label>
      <button disabled={pending} type="submit">
        {pending ? 'Enregistrement…' : 'Enregistrer'}
      </button>
      <Feedback state={state} />
    </form>
  );
}

export function PublishRewardVersionForm({
  tenantId,
  rewardId,
  rewardName,
  versionId,
  publishedVersion,
  operationKey,
}: {
  tenantId: string;
  rewardId: string;
  rewardName: string;
  versionId: string;
  publishedVersion: number;
  operationKey: string;
}) {
  const [state, action, pending] = useActionState(
    publishRewardVersionAction,
    initial(operationKey),
  );
  return (
    <form action={action} aria-label={`Publier le brouillon de ${rewardName}`}>
      <h3>Publier le brouillon</h3>
      <input type="hidden" name="tenantId" value={tenantId} />
      <input type="hidden" name="rewardId" value={rewardId} />
      <input type="hidden" name="versionId" value={versionId} />
      <input type="hidden" name="publishedVersion" value={publishedVersion} />
      <OperationFields state={state} operationKey={operationKey} />
      <button disabled={pending} type="submit">
        {pending ? 'Publication…' : `Publier ${rewardName}`}
      </button>
      <Feedback state={state} />
    </form>
  );
}

export function CreateRewardVersionForm({
  tenantId,
  rewardId,
  rewardName,
  template,
  operationKey,
}: {
  tenantId: string;
  rewardId: string;
  rewardName: string;
  template: RewardVersionInput;
  operationKey: string;
}) {
  const [state, action, pending] = useActionState(createRewardVersionAction, initial(operationKey));
  return (
    <form action={action} aria-label={`Créer une version de ${rewardName}`}>
      <h3>Changer le coût ou la description</h3>
      <p>Une nouvelle version est préparée ; l’actuelle reste valable jusqu’à la publication.</p>
      <p>{rewardName}</p>
      <input type="hidden" name="tenantId" value={tenantId} />
      <input type="hidden" name="rewardId" value={rewardId} />
      <input type="hidden" name="unit" value={template.unit} />
      <OperationFields state={state} operationKey={operationKey} />
      <label>
        Coût{' '}
        <input
          required
          name="costUnits"
          inputMode="numeric"
          pattern="0|[1-9][0-9]*"
          defaultValue={state.values.costUnits ?? template.costUnits}
        />
      </label>
      <label>
        Description{' '}
        <textarea
          required
          name="description"
          defaultValue={state.values.description ?? template.description}
        />
      </label>
      <label>
        Conditions{' '}
        <textarea
          name="conditionSummary"
          defaultValue={state.values.conditionSummary ?? conditionSummary(template)}
        />
      </label>
      <button disabled={pending} type="submit">
        {pending ? 'Création…' : 'Préparer la nouvelle version'}
      </button>
      <Feedback state={state} />
    </form>
  );
}

export function UpdateStockForm({
  tenantId,
  rewardId,
  rewardName,
  store,
  stock,
  operationKey,
}: {
  tenantId: string;
  rewardId: string;
  rewardName: string;
  store: RewardStoreOption;
  stock: RewardStockInput | undefined;
  operationKey: string;
}) {
  const [state, action, pending] = useActionState(updateRewardStockAction, initial(operationKey));
  return (
    <form action={action} aria-label={`Stock de ${rewardName} à ${store.name}`}>
      <h3>Stock — {store.name}</h3>
      <input type="hidden" name="tenantId" value={tenantId} />
      <input type="hidden" name="rewardId" value={rewardId} />
      <input type="hidden" name="storeId" value={store.id} />
      <input type="hidden" name="revision" value={stock?.revision ?? '0'} />
      <OperationFields state={state} operationKey={operationKey} />
      <label>
        Disponibilité{' '}
        <select name="mode" defaultValue={state.values.mode ?? stock?.mode ?? 'BOUNDED'}>
          <option value="UNLIMITED">Illimitée</option>
          <option value="BOUNDED">Quantité limitée</option>
        </select>
      </label>
      <label>
        Quantité restante (si limitée){' '}
        <input
          name="remainingQuantity"
          inputMode="numeric"
          pattern="0|[1-9][0-9]*"
          defaultValue={state.values.remainingQuantity ?? stock?.remainingQuantity ?? '0'}
        />
      </label>
      <label>
        Motif <input name="reason" maxLength={500} defaultValue={state.values.reason} />
      </label>
      <button disabled={pending} type="submit">
        {pending ? 'Enregistrement…' : 'Mettre à jour le stock'}
      </button>
      <Feedback state={state} />
    </form>
  );
}

export function ArchiveRewardForm({
  tenantId,
  rewardId,
  rewardName,
  revision,
  operationKey,
}: {
  tenantId: string;
  rewardId: string;
  rewardName: string;
  revision: string;
  operationKey: string;
}) {
  const [state, action, pending] = useActionState(archiveRewardAction, initial(operationKey));
  const [confirmed, setConfirmed] = useState(false);
  return (
    <form className="danger-form" action={action} aria-label={`Archiver ${rewardName}`}>
      <h3>Retirer cette récompense</h3>
      <p>Vos clients ne pourront plus l’obtenir. Cette action est définitive.</p>
      <input type="hidden" name="tenantId" value={tenantId} />
      <input type="hidden" name="rewardId" value={rewardId} />
      <input type="hidden" name="revision" value={revision} />
      <OperationFields state={state} operationKey={operationKey} />
      <label>
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(event) => setConfirmed(event.target.checked)}
        />{' '}
        Je confirme le retrait définitif
      </label>
      <button disabled={pending || !confirmed} type="submit">
        {pending ? 'Archivage…' : `Archiver ${rewardName}`}
      </button>
      <Feedback state={state} />
    </form>
  );
}
