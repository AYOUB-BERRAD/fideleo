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
  const [connectionsLoading, setConnectionsLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);

  useEffect(() => {
    void json<{ contexts: OperationContext[] }>('/caisses/api/contexts')
      .then((r) => setContexts(r.contexts))
      .catch(() => setContexts([]));
  }, []);
  useEffect(() => {
    if (!tenantId) {
      setConnections([]);
      setConnectionsLoading(false);
      return;
    }
    setConnectionsLoading(true);
    setConnections([]);
    setMessage('');
    void json<{ items: Connection[] }>(
      `/integrations/pos/api?tenantId=${encodeURIComponent(tenantId)}`,
    )
      .then((r) => setConnections(r.items))
      .catch((e: Error) => setMessage(e.message))
      .finally(() => setConnectionsLoading(false));
  }, [tenantId]);
  const loadDetail = async (id = connectionId) => {
    if (!tenantId || !id) return;
    setDetailLoading(true);
    setMessage('');
    try {
      setDetail(
        await json<Detail>(
          `/integrations/pos/api/detail?tenantId=${encodeURIComponent(tenantId)}&connectionId=${encodeURIComponent(id)}`,
        ),
      );
    } catch (error) {
      setDetail(null);
      setMessage(error instanceof Error ? error.message : 'Suivi indisponible.');
    } finally {
      setDetailLoading(false);
    }
  };
  const context = contexts?.find((item) => item.tenantId === tenantId);
  const currentConnection = connections.find(
    (connection) => connection.connectionId === connectionId,
  );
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
      setMessage('Lien enregistré. Les ventes en attente sont traitées de nouveau.');
      await loadDetail();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'Erreur réseau.');
    } finally {
      setPending(false);
    }
  };

  if (contexts === null) return <LoadingState title="Chargement de vos logiciels de caisse" />;
  if (contexts.length === 0)
    return (
      <EmptyState
        title="Réservé au propriétaire"
        description="Seul le propriétaire relie un logiciel de caisse."
      />
    );
  return (
    <div style={{ display: 'grid', gap: spacing.lg }}>
      <Surface elevated>
        <h2 style={{ fontSize: typography.size.headingSmall }}>Votre logiciel de caisse</h2>
        <p>
          Indiquez à Fideleo à quel magasin et à quel client correspondent les références de votre
          logiciel. Aucun secret ni paiement ne passe par cet écran.
        </p>
        {message ? (
          <Feedback tone={message.startsWith('Lien enregistré') ? 'success' : 'error'}>
            {message}
          </Feedback>
        ) : null}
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
        <FormField label="Logiciel de caisse">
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
      {connectionsLoading ? <LoadingState title="Chargement des connexions" /> : null}
      {tenantId && !connectionsLoading && connections.length === 0 ? (
        <EmptyState
          title="Aucun logiciel de caisse relié"
          description="Vous n’en avez pas besoin pour utiliser Fideleo : la tablette ou le téléphone suffit. Contactez-nous pour relier un logiciel."
        />
      ) : null}
      {connectionId && context ? (
        <>
          {currentConnection ? (
            <Surface>
              <p className="page-header__eyebrow">Connexion active</p>
              <h2>{currentConnection.name}</h2>
              <div className="screen-actions">
                <span className="status-badge status-badge--success">
                  {currentConnection.status === 'ACTIVE' ? 'Active' : currentConnection.status}
                </span>
                <span className="status-badge status-badge--muted">
                  {currentConnection.providerKey}
                </span>
              </div>
              <ul className="data-list">
                <li>{currentConnection.storeMappingCount} magasin(s) relié(s)</li>
                <li>{currentConnection.memberMappingCount} client(s) relié(s)</li>
                <li>{currentConnection.pendingCount} vente(s) en attente</li>
              </ul>
            </Surface>
          ) : null}
          {detailLoading ? <LoadingState title="Chargement des liens et du suivi" /> : null}
          <Surface>
            <p className="page-header__eyebrow">Correspondance</p>
            <h2>Relier un magasin</h2>
            <TextField
              label="Référence du magasin dans votre logiciel"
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
              disabled={detailLoading || !externalStoreRef || !storeId}
              loading={pending}
              onClick={() => void save('store')}
            >
              Relier le magasin
            </Button>
          </Surface>
          <Surface>
            <p className="page-header__eyebrow">Correspondance</p>
            <h2>Relier un client</h2>
            <p>Aucun rapprochement par email, téléphone ou nom n’est fait à votre place.</p>
            <TextField
              label="Référence du client dans votre logiciel"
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
              label="Identifiant du client dans Fideleo"
              value={membershipId}
              onChange={(e) => setMembershipId(e.target.value)}
            />
            <Button
              disabled={detailLoading || !externalMemberRef || !membershipId}
              loading={pending}
              onClick={() => void save('member')}
            >
              Relier le client
            </Button>
          </Surface>
          <Surface>
            <p className="page-header__eyebrow">Suivi</p>
            <h2>Dernières ventes reçues</h2>
            {detail?.diagnostics.length ? (
              <ul className="data-list">
                {detail.diagnostics.map((d) => (
                  <li key={d.inboxId}>
                    {d.eventType} · {d.externalEventId} · {d.status}
                    {d.reason ? ` · ${d.reason}` : ''}
                  </li>
                ))}
              </ul>
            ) : (
              <p>Aucune vente reçue récemment.</p>
            )}
          </Surface>
        </>
      ) : null}
    </div>
  );
}
