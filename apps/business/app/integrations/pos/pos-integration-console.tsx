'use client';

import { spacing, typography } from '@fideleo/design-tokens';
import {
  Button,
  EmptyState,
  Feedback,
  FormField,
  LoadingState,
  Surface,
  TextField,
} from '@fideleo/ui-web';
import { useEffect, useState } from 'react';
import type { OperationContext } from '../../operations/operations-console';

interface Connection {
  connectionId: string;
  providerKey: string;
  name: string;
  status: string;
  storeMappingCount: string;
  memberMappingCount: string;
  pendingCount: string;
}
interface Detail {
  mappings: Array<{
    kind: 'STORE' | 'MEMBER';
    mappingId: string;
    externalRef: string;
    targetId: string;
    targetName: string;
    targetStatus: string;
    version: string;
  }>;
  diagnostics: Array<{
    inboxId: string;
    eventType: string;
    externalEventId: string;
    status: string;
    reason: string | null;
    externalStoreRef: string;
    externalMemberRef: string | null;
  }>;
}
async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, cache: 'no-store' });
  const body = await response.json();
  if (!response.ok) throw new Error(body.detail ?? 'Erreur réseau.');
  return body as T;
}

export function PosIntegrationConsole() {
  const [contexts, setContexts] = useState<OperationContext[] | null>(null);
  const [tenantId, setTenantId] = useState('');
  const [connections, setConnections] = useState<Connection[]>([]);
  const [connectionId, setConnectionId] = useState('');
  const [detail, setDetail] = useState<Detail | null>(null);
  const [externalStoreRef, setExternalStoreRef] = useState('');
  const [storeId, setStoreId] = useState('');
  const [externalMemberRef, setExternalMemberRef] = useState('');
  const [membershipId, setMembershipId] = useState('');
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);

  useEffect(() => {
    void json<{ contexts: OperationContext[] }>('/operations/api/contexts')
      .then((r) => setContexts(r.contexts))
      .catch(() => setContexts([]));
  }, []);
  useEffect(() => {
    if (!tenantId) {
      setConnections([]);
      return;
    }
    void json<{ items: Connection[] }>(
      `/integrations/pos/api?tenantId=${encodeURIComponent(tenantId)}`,
    )
      .then((r) => setConnections(r.items))
      .catch((e: Error) => setMessage(e.message));
  }, [tenantId]);
  const loadDetail = async (id = connectionId) => {
    if (!tenantId || !id) return;
    setDetail(
      await json<Detail>(
        `/integrations/pos/api/detail?tenantId=${encodeURIComponent(tenantId)}&connectionId=${encodeURIComponent(id)}`,
      ),
    );
  };
  const context = contexts?.find((item) => item.tenantId === tenantId);
  const currentStoreMapping = detail?.mappings.find(
    (mapping) => mapping.kind === 'STORE' && mapping.externalRef === externalStoreRef,
  );
  const currentMemberMapping = detail?.mappings.find(
    (mapping) => mapping.kind === 'MEMBER' && mapping.externalRef === externalMemberRef,
  );
  const save = async (kind: 'store' | 'member') => {
    setPending(true);
    setMessage('');
    try {
      const body =
        kind === 'store'
          ? { tenantId, connectionId, externalStoreRef, storeId }
          : { tenantId, connectionId, externalMemberRef, membershipId };
      const currentMapping = kind === 'store' ? currentStoreMapping : currentMemberMapping;
      await json(`/integrations/pos/api/${kind}-mapping`, {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          ...(currentMapping ? { 'if-match': `"${currentMapping.version}"` } : {}),
        },
        body: JSON.stringify(body),
      });
      setMessage('Mapping enregistré et événements concernés remis en file.');
      await loadDetail();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'Erreur réseau.');
    } finally {
      setPending(false);
    }
  };

  if (contexts === null) return <LoadingState title="Chargement des intégrations POS" />;
  if (contexts.length === 0)
    return (
      <EmptyState
        title="Aucune intégration accessible"
        description="Un accès propriétaire actif est requis."
      />
    );
  return (
    <div style={{ display: 'grid', gap: spacing.lg }}>
      <Surface elevated>
        <h1 style={{ fontSize: typography.size.heading }}>Intégrations POS</h1>
        <p>
          Mapping contrôlé des références externes. Aucun secret, paiement ou fournisseur réel n’est
          exposé.
        </p>
        {message ? <Feedback tone="information">{message}</Feedback> : null}
        <FormField label="Enseigne">
          {(props) => (
            <select
              {...props}
              value={tenantId}
              onChange={(e) => {
                setTenantId(e.target.value);
                setConnectionId('');
                setDetail(null);
              }}
            >
              <option value="">Choisir</option>
              {contexts
                .filter((c) => c.role === 'OWNER')
                .map((c) => (
                  <option key={c.tenantId} value={c.tenantId}>
                    {c.tenantName}
                  </option>
                ))}
            </select>
          )}
        </FormField>
        <FormField label="Connexion POS">
          {(props) => (
            <select
              {...props}
              value={connectionId}
              disabled={!tenantId}
              onChange={(e) => {
                setConnectionId(e.target.value);
                void loadDetail(e.target.value);
              }}
            >
              <option value="">Choisir</option>
              {connections.map((c) => (
                <option key={c.connectionId} value={c.connectionId}>
                  {c.name} · {c.providerKey}
                </option>
              ))}
            </select>
          )}
        </FormField>
      </Surface>
      {connectionId && context ? (
        <>
          <Surface>
            <h2>Mapping magasin</h2>
            <TextField
              label="Référence magasin externe"
              value={externalStoreRef}
              onChange={(e) => setExternalStoreRef(e.target.value)}
            />
            {currentStoreMapping ? (
              <Feedback tone="information">
                Référence externe : {currentStoreMapping.externalRef}. Actuel :{' '}
                {currentStoreMapping.targetName} · Version : {currentStoreMapping.version}
              </Feedback>
            ) : null}
            <FormField label="Magasin Fideleo">
              {(props) => (
                <select {...props} value={storeId} onChange={(e) => setStoreId(e.target.value)}>
                  <option value="">Choisir</option>
                  {context.stores.map((s) => (
                    <option key={s.storeId} value={s.storeId}>
                      {s.storeName}
                    </option>
                  ))}
                </select>
              )}
            </FormField>
            <Button
              disabled={!externalStoreRef || !storeId}
              loading={pending}
              onClick={() => void save('store')}
            >
              Enregistrer le mapping magasin
            </Button>
          </Surface>
          <Surface>
            <h2>Mapping membre explicite</h2>
            <p>Aucun rapprochement par email, téléphone ou nom n’est effectué.</p>
            <TextField
              label="Référence membre externe"
              value={externalMemberRef}
              onChange={(e) => setExternalMemberRef(e.target.value)}
            />
            {currentMemberMapping ? (
              <Feedback tone="information">
                Référence externe : {currentMemberMapping.externalRef}. Actuel :{' '}
                {currentMemberMapping.targetName} · Version : {currentMemberMapping.version}
              </Feedback>
            ) : null}
            <TextField
              label="Identifiant Membership validé"
              value={membershipId}
              onChange={(e) => setMembershipId(e.target.value)}
            />
            <Button
              disabled={!externalMemberRef || !membershipId}
              loading={pending}
              onClick={() => void save('member')}
            >
              Enregistrer le mapping membre
            </Button>
          </Surface>
          <Surface>
            <h2>Diagnostics</h2>
            {detail?.diagnostics.length ? (
              <ul>
                {detail.diagnostics.map((d) => (
                  <li key={d.inboxId}>
                    {d.eventType} · {d.externalEventId} · {d.status}
                    {d.reason ? ` · ${d.reason}` : ''}
                  </li>
                ))}
              </ul>
            ) : (
              <p>Aucun événement récent.</p>
            )}
          </Surface>
        </>
      ) : null}
    </div>
  );
}
