'use client';

import { colors, spacing, typography } from '@fideleo/design-tokens';
import { Button, EmptyState, Feedback, LoadingState, Surface } from '@fideleo/ui-web';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { NoBusinessState } from '../components/no-business-state';
import type { OperationContext } from '../operations/operations-console';

/** Gestion des caisses du propriétaire (FID-80, ADR-015). */
export interface StoreTerminalView {
  id: string;
  storeId: string;
  label: string;
  status: 'PENDING' | 'EXPIRED' | 'ACTIVE' | 'REVOKED';
  activationExpiresAt: string | null;
  createdAt: string;
  activatedAt: string | null;
  lastSeenAt: string | null;
  revokedAt: string | null;
}

export interface CreatedTerminalView {
  terminal: StoreTerminalView;
  activationToken: string;
  activationCode: string;
  activationExpiresAt: string;
}

export interface TerminalsTransport {
  contexts(): Promise<{ contexts: OperationContext[] }>;
  list(tenantId: string, storeId: string): Promise<{ items: StoreTerminalView[] }>;
  create(input: { tenantId: string; storeId: string; label: string }): Promise<CreatedTerminalView>;
  revoke(input: { tenantId: string; terminalId: string }): Promise<{ revoked: boolean }>;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, cache: 'no-store' });
  const payload = (await response.json().catch(() => null)) as (T & { detail?: string }) | null;
  if (!response.ok || !payload) throw new Error(payload?.detail ?? `Erreur ${response.status}.`);
  return payload;
}

const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

export const browserTerminalsTransport: TerminalsTransport = {
  contexts: () => request('/caisses/api/contexts'),
  list: (tenantId, storeId) =>
    request(
      `/caisses/api?tenantId=${encodeURIComponent(tenantId)}&storeId=${encodeURIComponent(storeId)}`,
    ),
  create: (input) => request('/caisses/api', json(input)),
  revoke: (input) => request('/caisses/api/revocation', json(input)),
};

const statusLabel: Record<StoreTerminalView['status'], string> = {
  PENDING: 'En attente d’activation',
  EXPIRED: 'Lien expiré',
  ACTIVE: 'Active',
  REVOKED: 'Coupée',
};

function dateTime(value: string | null): string {
  return value
    ? new Intl.DateTimeFormat('fr-MA', { dateStyle: 'short', timeStyle: 'short' }).format(
        new Date(value),
      )
    : '—';
}

export function activationLink(origin: string, token: string): string {
  return `${origin}/caisse/activer#t=${token}`;
}

export function whatsappShareUrl(link: string, code: string, label: string): string {
  const text = `Caisse Fideleo « ${label} » : ouvre ce lien sur la tablette du comptoir ${link} (ou tape le code ${code}). Valable 24 h.`;
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

export function TerminalsPanel({
  transport = browserTerminalsTransport,
  origin,
}: {
  transport?: TerminalsTransport;
  origin?: string;
}) {
  const [owned, setOwned] = useState<OperationContext[] | null>(null);
  const [noBusiness, setNoBusiness] = useState(false);
  const [selection, setSelection] = useState<{ tenantId: string; storeId: string } | null>(null);
  const [terminals, setTerminals] = useState<StoreTerminalView[] | null>(null);
  const [label, setLabel] = useState('');
  const [created, setCreated] = useState<CreatedTerminalView | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    transport
      .contexts()
      .then(({ contexts }) => {
        const owners = contexts.filter((context) => context.role === 'OWNER');
        setNoBusiness(contexts.length === 0);
        setOwned(owners);
        const first = owners[0];
        const store = first?.stores[0];
        if (first && store) setSelection({ tenantId: first.tenantId, storeId: store.storeId });
      })
      .catch((error: unknown) => {
        setOwned([]);
        setMessage(error instanceof Error ? error.message : 'Accès indisponible.');
      });
  }, [transport]);

  const reload = useCallback(async () => {
    if (!selection) return;
    try {
      setTerminals((await transport.list(selection.tenantId, selection.storeId)).items);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Liste indisponible.');
    }
  }, [selection, transport]);

  useEffect(() => {
    setTerminals(null);
    setCreated(null);
    void reload();
  }, [reload]);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selection || label.trim().length === 0) {
      setMessage('Donnez un nom à la caisse, par exemple « Comptoir ».');
      return;
    }
    setPending(true);
    setMessage('');
    try {
      setCreated(await transport.create({ ...selection, label: label.trim() }));
      setLabel('');
      await reload();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Création impossible.');
    } finally {
      setPending(false);
    }
  }

  async function revoke(terminal: StoreTerminalView) {
    if (!selection) return;
    setMessage('');
    try {
      await transport.revoke({ tenantId: selection.tenantId, terminalId: terminal.id });
      if (created?.terminal.id === terminal.id) setCreated(null);
      await reload();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Révocation impossible.');
    }
  }

  if (!owned) return <LoadingState title="Chargement de vos magasins" />;
  if (noBusiness) return <NoBusinessState />;
  if (owned.length === 0)
    return (
      <EmptyState
        title="Réservé au propriétaire"
        description={message || 'Seul le propriétaire du commerce ouvre et coupe les caisses.'}
      />
    );

  const context = owned.find((item) => item.tenantId === selection?.tenantId);
  const link = created
    ? activationLink(origin ?? window.location.origin, created.activationToken)
    : '';

  return (
    <div style={{ color: colors.textPrimary, display: 'grid', gap: spacing.lg }}>
      <Surface elevated>
        <form onSubmit={(event) => void create(event)} style={{ display: 'grid', gap: spacing.md }}>
          <label>
            Magasin
            <select
              aria-label="Magasin de la caisse"
              value={selection ? `${selection.tenantId}/${selection.storeId}` : ''}
              onChange={(event) => {
                const [tenantId, storeId] = event.target.value.split('/');
                setSelection(tenantId && storeId ? { tenantId, storeId } : null);
              }}
            >
              {owned.flatMap((item) =>
                item.stores.map((store) => (
                  <option key={store.storeId} value={`${item.tenantId}/${store.storeId}`}>
                    {item.tenantName} · {store.storeName}
                  </option>
                )),
              )}
            </select>
          </label>
          <label>
            Nom de la caisse
            <input
              aria-label="Nom de la caisse"
              maxLength={60}
              placeholder="Comptoir, Youssef…"
              value={label}
              onChange={(event) => setLabel(event.target.value)}
            />
          </label>
          <Button type="submit" disabled={pending || !context}>
            {pending ? 'Création…' : 'Ouvrir une caisse'}
          </Button>
        </form>
        {message ? <Feedback tone="warning">{message}</Feedback> : null}
      </Surface>

      {created ? (
        <Surface>
          <p className="page-header__eyebrow">À envoyer maintenant : affiché une seule fois</p>
          <h2 style={{ fontSize: typography.size.headingSmall }}>
            Caisse « {created.terminal.label} » prête à activer
          </h2>
          <p>
            Sur la tablette, ouvrez le lien ou allez sur <code>/caisse/activer</code> et tapez le
            code. Valable jusqu’au {dateTime(created.activationExpiresAt)}, une seule fois.
          </p>
          <p
            aria-label="Code d'activation"
            style={{ fontSize: 32, fontWeight: 700, letterSpacing: '0.12em' }}
          >
            {created.activationCode}
          </p>
          <p style={{ wordBreak: 'break-all' }}>
            <a href={link}>{link}</a>
          </p>
          <a
            href={whatsappShareUrl(link, created.activationCode, created.terminal.label)}
            target="_blank"
            rel="noreferrer noopener"
          >
            Envoyer par WhatsApp
          </a>
        </Surface>
      ) : null}

      <Surface>
        <h2 style={{ fontSize: typography.size.headingSmall, marginBlockStart: 0 }}>
          Caisses de ce magasin
        </h2>
        {!terminals ? (
          <p role="status">Chargement…</p>
        ) : terminals.length === 0 ? (
          <p>Aucune caisse pour l’instant.</p>
        ) : (
          <ul
            style={{ display: 'grid', gap: spacing.sm, paddingInlineStart: 0, listStyle: 'none' }}
          >
            {terminals.map((terminal) => (
              <li
                key={terminal.id}
                style={{ display: 'flex', gap: spacing.md, alignItems: 'center', flexWrap: 'wrap' }}
              >
                <strong>{terminal.label}</strong>
                <span>{statusLabel[terminal.status]}</span>
                <span>
                  {terminal.status === 'ACTIVE'
                    ? `Vue le ${dateTime(terminal.lastSeenAt)}`
                    : `Créée le ${dateTime(terminal.createdAt)}`}
                </span>
                {terminal.status === 'REVOKED' ? null : (
                  <Button onClick={() => void revoke(terminal)}>
                    {terminal.status === 'ACTIVE' ? 'Couper la caisse' : 'Annuler'}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Surface>
    </div>
  );
}
