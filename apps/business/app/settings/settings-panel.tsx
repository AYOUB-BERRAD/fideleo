'use client';

import { colors, spacing, typography } from '@fideleo/design-tokens';
import {
  Button,
  EmptyState,
  Feedback,
  ForbiddenState,
  LoadingState,
  Surface,
} from '@fideleo/ui-web';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  browserOperationsTransport,
  type OperationContext,
  type OperationsTransport,
} from '../operations/operations-console';

const preferenceKey = 'fideleo.business.operation-context.v1';

function roleLabel(role: OperationContext['role']): string {
  return {
    OWNER: 'Propriétaire',
    MANAGER: 'Manager',
    CASHIER: 'Caisse',
    MARKETING: 'Marketing',
    ANALYST: 'Analyse',
  }[role];
}

export function BusinessSettings({
  transport = browserOperationsTransport,
  revalidationMs = 30_000,
}: {
  transport?: Pick<OperationsTransport, 'contexts'>;
  revalidationMs?: number;
}) {
  const [contexts, setContexts] = useState<OperationContext[] | null>(null);
  const [selection, setSelection] = useState<{ tenantId: string; storeId: string } | null>(null);
  const [message, setMessage] = useState('');
  const generation = useRef(0);

  const selectedContext = contexts?.find((item) => item.tenantId === selection?.tenantId);
  const selectedStore = selectedContext?.stores.find((item) => item.storeId === selection?.storeId);

  const choose = useCallback((next: { tenantId: string; storeId: string } | null) => {
    setSelection(next);
    setMessage('');
    if (next) localStorage.setItem(preferenceKey, JSON.stringify(next));
    else localStorage.removeItem(preferenceKey);
  }, []);

  const load = useCallback(async () => {
    const request = generation.current + 1;
    generation.current = request;
    try {
      const response = await transport.contexts();
      if (generation.current !== request) return;
      setContexts(response.contexts);
      setSelection((current) => {
        let candidate = current;
        if (!candidate) {
          try {
            candidate = JSON.parse(localStorage.getItem(preferenceKey) ?? 'null') as typeof current;
          } catch {
            localStorage.removeItem(preferenceKey);
          }
        }
        const valid = response.contexts
          .find((context) => context.tenantId === candidate?.tenantId)
          ?.stores.some((store) => store.storeId === candidate?.storeId);
        if (valid) return candidate;
        if (candidate) {
          localStorage.removeItem(preferenceKey);
          setMessage('Votre accès à ce contexte a été retiré.');
        }
        if (response.contexts.length === 1 && response.contexts[0]!.stores.length === 1) {
          const only = {
            tenantId: response.contexts[0]!.tenantId,
            storeId: response.contexts[0]!.stores[0]!.storeId,
          };
          localStorage.setItem(preferenceKey, JSON.stringify(only));
          return only;
        }
        return null;
      });
    } catch {
      if (generation.current === request) {
        setContexts([]);
        setSelection(null);
        setMessage('Impossible de vérifier vos accès. Réessayez en ligne.');
      }
    }
  }, [transport]);

  useEffect(() => {
    void load();
    const interval =
      revalidationMs > 0 ? window.setInterval(() => void load(), revalidationMs) : null;
    const visible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', visible);
    return () => {
      generation.current += 1;
      if (interval !== null) window.clearInterval(interval);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [load, revalidationMs]);

  const capabilities = useMemo(() => {
    if (!selectedStore) return [];
    return [
      selectedStore.canResolveQr ? 'Identifier un client' : null,
      selectedStore.canEarn ? 'Enregistrer une visite' : null,
      selectedStore.canFulfill ? 'Valider une remise' : null,
    ].filter((item): item is string => Boolean(item));
  }, [selectedStore]);

  if (!contexts) return <LoadingState title="Chargement des paramètres accessibles" />;
  if (contexts.length === 0) {
    return (
      <ForbiddenState
        title="Paramètres indisponibles"
        description={message || 'Aucun contexte Business actif ne vous est attribué.'}
        action={<Button onClick={() => void load()}>Revérifier mes accès</Button>}
      />
    );
  }

  return (
    <div style={{ color: colors.textPrimary, display: 'grid', gap: spacing.lg }}>
      <Surface elevated>
        <h2 style={{ fontSize: typography.size.headingSmall, marginBlockStart: 0 }}>
          Contexte de travail
        </h2>
        <p>
          La sélection locale facilite la navigation. Les accès restent vérifiés par le serveur et
          ne sont jamais accordés par ce navigateur.
        </p>
        {message ? <Feedback tone="warning">{message}</Feedback> : null}
        <div style={{ display: 'grid', gap: spacing.md }}>
          <label>
            Enseigne
            <select
              aria-label="Enseigne des paramètres"
              value={selection?.tenantId ?? ''}
              onChange={(event) => {
                const context = contexts.find((item) => item.tenantId === event.target.value);
                choose(
                  context
                    ? { tenantId: context.tenantId, storeId: context.stores[0]?.storeId ?? '' }
                    : null,
                );
              }}
            >
              <option value="">Choisir une enseigne</option>
              {contexts.map((context) => (
                <option key={context.tenantId} value={context.tenantId}>
                  {context.tenantName}
                </option>
              ))}
            </select>
          </label>
          <label>
            Magasin
            <select
              aria-label="Magasin des paramètres"
              disabled={!selectedContext}
              value={selection?.storeId ?? ''}
              onChange={(event) =>
                choose(
                  selectedContext
                    ? { tenantId: selectedContext.tenantId, storeId: event.target.value }
                    : null,
                )
              }
            >
              <option value="">Choisir un magasin</option>
              {(selectedContext?.stores ?? []).map((store) => (
                <option key={store.storeId} value={store.storeId}>
                  {store.storeName}
                </option>
              ))}
            </select>
          </label>
        </div>
      </Surface>
      {selectedContext && selectedStore ? (
        <Surface>
          <p className="page-header__eyebrow">Accès vérifié</p>
          <h2>Contexte courant</h2>
          <p role="status">
            Enseigne : {selectedContext.tenantName} · Magasin : {selectedStore.storeName} · Rôle :{' '}
            {roleLabel(selectedContext.role)}
          </p>
          <p>
            Capacités opérationnelles :{' '}
            {capabilities.length > 0 ? capabilities.join(' · ') : 'Aucune dans ce magasin'}.
          </p>
          <p>
            Aucun contrôle Campaign, conservation arbitraire ou canal marketing n’est proposé ici.
          </p>
        </Surface>
      ) : (
        <EmptyState
          title="Choisissez un contexte"
          description="Seuls les tenants et magasins actifs autorisés par votre rôle sont proposés."
        />
      )}
    </div>
  );
}
