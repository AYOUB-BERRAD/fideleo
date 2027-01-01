'use client';

import { colors, spacing } from '@fideleo/design-tokens';
import { Button, EmptyState, Feedback, LoadingState, Surface } from '@fideleo/ui-web';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { NoBusinessState } from '../components/no-business-state';
import type { OperationContext } from '../operations/operations-console';

/** Magasins du commerce (FID-110) : liste, ajout et nouveau nom. */
export interface SavedStore {
  storeId: string;
  storeName: string;
}

export interface AddedStore extends SavedStore {
  /** Vrai s'il reste un stock de récompense à saisir pour ce magasin. */
  rewardsToSet: boolean;
}

export interface StoresTransport {
  contexts(): Promise<{ contexts: OperationContext[] }>;
  add(input: { tenantId: string; name: string }): Promise<AddedStore>;
  rename(input: { tenantId: string; storeId: string; name: string }): Promise<SavedStore>;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, cache: 'no-store' });
  const payload = (await response.json().catch(() => null)) as (T & { detail?: string }) | null;
  if (!response.ok || !payload) throw new Error(payload?.detail ?? `Erreur ${response.status}.`);
  return payload;
}

const send = <T extends SavedStore>(method: 'POST' | 'PATCH', body: unknown) =>
  request<T>('/magasins/api', {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

export const browserStoresTransport: StoresTransport = {
  contexts: () => request('/caisses/api/contexts'),
  add: (input) => send('POST', input),
  rename: (input) => send('PATCH', input),
};

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : 'Enregistrement impossible.';

interface StoreRow extends AddedStore {
  tenantId: string;
}

export function StoresPanel({
  transport = browserStoresTransport,
}: {
  transport?: StoresTransport;
}) {
  const [contexts, setContexts] = useState<OperationContext[] | null>(null);
  const [tenantId, setTenantId] = useState('');
  const [added, setAdded] = useState<StoreRow | null>(null);
  const [failure, setFailure] = useState('');

  useEffect(() => {
    transport
      .contexts()
      .then(({ contexts: all }) => {
        setContexts(all);
        setTenantId(all.find((item) => item.role === 'OWNER')?.tenantId ?? '');
      })
      .catch((error: unknown) => setFailure(errorText(error)));
  }, [transport]);

  if (!contexts)
    return failure ? (
      <Feedback tone="warning">{failure}</Feedback>
    ) : (
      <LoadingState title="Chargement de tes magasins" />
    );
  if (contexts.length === 0) return <NoBusinessState />;
  const owned = contexts.filter((item) => item.role === 'OWNER');
  const context = owned.find((item) => item.tenantId === tenantId);
  if (!context)
    return (
      <EmptyState
        title="Réservé au propriétaire"
        description="Seul le propriétaire ajoute ou renomme un magasin."
      />
    );

  /** Met à jour la liste à l'écran avec ce que le serveur a enregistré. */
  const keep = (saved: SavedStore) =>
    setContexts((current) =>
      (current ?? []).map((item) => {
        if (item.tenantId !== tenantId) return item;
        const known = item.stores.some((store) => store.storeId === saved.storeId);
        return {
          ...item,
          stores: known
            ? item.stores.map((store) =>
                store.storeId === saved.storeId ? { ...store, storeName: saved.storeName } : store,
              )
            : [...item.stores, { canResolveQr: true, canEarn: true, canFulfill: true, ...saved }],
        };
      }),
    );

  return (
    <div
      style={{
        color: colors.textPrimary,
        display: 'grid',
        gridTemplateColumns: 'minmax(0, 1fr)',
        gap: spacing.lg,
      }}
    >
      {owned.length > 1 ? (
        <label>
          Commerce{' '}
          <select
            value={tenantId}
            onChange={(event) => {
              setAdded(null);
              setTenantId(event.target.value);
            }}
          >
            {owned.map((item) => (
              <option key={item.tenantId} value={item.tenantId}>
                {item.tenantName}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <ul
        aria-label="Magasins"
        style={{ display: 'grid', gap: spacing.md, listStyle: 'none', margin: 0, padding: 0 }}
      >
        {context.stores.map((store) => (
          <li key={store.storeId}>
            <Surface>
              <StoreNameForm
                label={`Nom du magasin ${store.storeName}`}
                initial={store.storeName}
                action="Renommer"
                onSubmit={async (name) => {
                  keep(await transport.rename({ tenantId, storeId: store.storeId, name }));
                  return 'Nom enregistré.';
                }}
              />
            </Surface>
          </li>
        ))}
      </ul>
      <Surface elevated>
        <h2 style={{ marginBlockStart: 0 }}>Ajouter un magasin</h2>
        <StoreNameForm
          label="Nom du nouveau magasin"
          initial=""
          action="Ajouter"
          clearOnSuccess
          onSubmit={async (name) => {
            const { rewardsToSet, ...saved } = await transport.add({ tenantId, name });
            keep(saved);
            setAdded({ tenantId, rewardsToSet, ...saved });
            return `${saved.storeName} est ajouté.`;
          }}
        />
        {added ? (
          <div>
            <p>À faire pour {added.storeName} :</p>
            <ol>
              <li>
                <a
                  href={`/directory-settings?${new URLSearchParams({
                    tenantId: added.tenantId,
                    storeId: added.storeId,
                  })}`}
                >
                  Le publier dans l’annuaire
                </a>{' '}
                : sans cela, le QR de son affiche ne fonctionne pas.
              </li>
              <li>
                <a href="/horaires">Saisir ses horaires</a>
              </li>
              <li>
                <a href="/caisses">Ouvrir sa caisse</a>
              </li>
              {added.rewardsToSet ? (
                <li>
                  <a href={`/rewards?${new URLSearchParams({ tenantId: added.tenantId })}`}>
                    Saisir le stock de ses récompenses
                  </a>{' '}
                  : sans stock, elles n’y sont pas remises.
                </li>
              ) : null}
            </ol>
          </div>
        ) : null}
      </Surface>
    </div>
  );
}

function StoreNameForm({
  label,
  initial,
  action,
  clearOnSuccess = false,
  onSubmit,
}: {
  label: string;
  initial: string;
  action: string;
  clearOnSuccess?: boolean;
  onSubmit: (name: string) => Promise<string>;
}) {
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'warning'; text: string } | null>(
    null,
  );
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // Un double appui ne crée pas deux magasins.
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setMessage(null);
    try {
      setMessage({ tone: 'success', text: await onSubmit(name.trim()) });
      if (clearOnSuccess) setName('');
    } catch (error) {
      setMessage({ tone: 'warning', text: errorText(error) });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <form
      onSubmit={(event) => void submit(event)}
      style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'end', gap: spacing.sm }}
    >
      <label style={{ flex: '1 1 14rem', minWidth: 0 }}>
        {label}
        <input
          value={name}
          maxLength={120}
          required
          onChange={(event) => {
            setMessage(null);
            setName(event.target.value);
          }}
          style={{ width: '100%', boxSizing: 'border-box' }}
        />
      </label>
      <Button
        type="submit"
        variant={clearOnSuccess ? 'primary' : 'secondary'}
        disabled={!name.trim() || name.trim() === initial}
        loading={busy}
        loadingLabel="Enregistrement…"
      >
        {action}
      </Button>
      {message ? (
        <div style={{ flexBasis: '100%' }}>
          <Feedback tone={message.tone}>{message.text}</Feedback>
        </div>
      ) : null}
    </form>
  );
}
