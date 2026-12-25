'use client';

import { colors, radii, spacing, typography } from '@fideleo/design-tokens';
import { Button, EmptyState, Feedback, LoadingState, Surface } from '@fideleo/ui-web';
import { useEffect, useState, type FormEvent } from 'react';
import { NoBusinessState } from '../components/no-business-state';
import type { OperationContext } from '../operations/operations-console';

/** Message du commerçant sur la carte Wallet (FID-89, ADR-021). */
export interface MerchantMessages {
  tenantId: string;
  /** Clients joignables : carte Google active et consentement WALLET. */
  audience: number;
  nextAllowedAt: string | null;
  items: {
    id: string;
    header: string;
    body: string;
    createdAt: string;
    recipients: number;
    delivered: number;
  }[];
}

export interface MerchantMessagesTransport {
  contexts(): Promise<{ contexts: OperationContext[] }>;
  read(tenantId: string): Promise<MerchantMessages>;
  send(input: { tenantId: string; header: string; body: string }): Promise<MerchantMessages>;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, cache: 'no-store' });
  const payload = (await response.json().catch(() => null)) as (T & { detail?: string }) | null;
  if (!response.ok || !payload) throw new Error(payload?.detail ?? `Erreur ${response.status}.`);
  return payload;
}

export const browserMerchantMessagesTransport: MerchantMessagesTransport = {
  contexts: () => request('/caisses/api/contexts'),
  read: (tenantId) => request(`/messages/api?tenantId=${encodeURIComponent(tenantId)}`),
  send: (input) =>
    request('/messages/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    }),
};

const headerLimit = 40;
const bodyLimit = 200;
const length = (value: string) => [...value.trim()].length;

function formatDate(value: string): string {
  return new Intl.DateTimeFormat('fr-FR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value));
}

export function MerchantMessagesPanel({
  transport = browserMerchantMessagesTransport,
}: {
  transport?: MerchantMessagesTransport;
}) {
  const [managed, setManaged] = useState<OperationContext[] | null>(null);
  const [noBusiness, setNoBusiness] = useState(false);
  const [tenantId, setTenantId] = useState<string | null>(null);
  const [state, setState] = useState<MerchantMessages | null>(null);
  const [header, setHeader] = useState('');
  const [body, setBody] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'warning'; text: string } | null>(
    null,
  );

  useEffect(() => {
    transport
      .contexts()
      .then(({ contexts }) => {
        const allowed = contexts.filter(
          (context) =>
            context.role === 'OWNER' || context.role === 'MANAGER' || context.role === 'MARKETING',
        );
        setNoBusiness(contexts.length === 0);
        setManaged(allowed);
        setTenantId(allowed[0]?.tenantId ?? null);
      })
      .catch((error: unknown) => {
        setManaged([]);
        setMessage({
          tone: 'warning',
          text: error instanceof Error ? error.message : 'Accès indisponible.',
        });
      });
  }, [transport]);

  useEffect(() => {
    if (!tenantId) return;
    let current = true;
    setState(null);
    transport
      .read(tenantId)
      .then((value) => {
        if (current) setState(value);
      })
      .catch((error: unknown) => {
        if (current)
          setMessage({
            tone: 'warning',
            text: error instanceof Error ? error.message : 'Lecture impossible.',
          });
      });
    return () => {
      current = false;
    };
  }, [tenantId, transport]);

  const valid =
    length(header) >= 1 &&
    length(header) <= headerLimit &&
    length(body) >= 1 &&
    length(body) <= bodyLimit;

  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid) return;
    setMessage(null);
    setConfirming(true);
  }

  async function send() {
    if (!tenantId) return;
    setPending(true);
    setMessage(null);
    try {
      const next = await transport.send({ tenantId, header: header.trim(), body: body.trim() });
      const recipients = next.items[0]?.recipients ?? 0;
      setState(next);
      setHeader('');
      setBody('');
      setMessage({
        tone: 'success',
        text: `Message envoyé à ${recipients} carte${recipients > 1 ? 's' : ''}. Il arrive dans les prochaines heures, jamais entre 21 h et 9 h.`,
      });
    } catch (error) {
      setMessage({
        tone: 'warning',
        text: error instanceof Error ? error.message : 'Envoi impossible.',
      });
    } finally {
      setPending(false);
      setConfirming(false);
    }
  }

  if (!managed) return <LoadingState title="Chargement de vos commerces" />;
  if (noBusiness) return <NoBusinessState />;
  if (managed.length === 0)
    return (
      <EmptyState
        title="Réservé au propriétaire, aux managers et au marketing"
        description={message?.text ?? 'Votre rôle ne permet pas d’envoyer de message.'}
      />
    );

  const fieldStyle = {
    display: 'block',
    inlineSize: '100%',
    boxSizing: 'border-box' as const,
    marginBlockStart: spacing.xs,
    padding: spacing.sm,
    borderRadius: radii.md,
    border: `1px solid ${colors.border}`,
    font: 'inherit',
  };

  return (
    <div style={{ color: colors.textPrimary, display: 'grid', gap: spacing.lg }}>
      {managed.length > 1 ? (
        <label>
          Commerce
          <select
            aria-label="Commerce"
            value={tenantId ?? ''}
            onChange={(event) => {
              setMessage(null);
              setConfirming(false);
              setTenantId(event.target.value);
            }}
          >
            {managed.map((context) => (
              <option key={context.tenantId} value={context.tenantId}>
                {context.tenantName}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      {!state ? (
        message ? (
          <Feedback tone={message.tone}>{message.text}</Feedback>
        ) : (
          <LoadingState title="Chargement des messages" />
        )
      ) : (
        <>
          <Surface elevated>
            <p style={{ marginBlockStart: 0, fontSize: typography.size.headingSmall }}>
              <strong>{state.audience}</strong>{' '}
              {state.audience > 1 ? 'clients peuvent' : 'client peut'} recevoir votre message.
            </p>
            <p style={{ marginBlockEnd: 0 }}>
              Seuls les clients qui ont accepté les messages sur leur carte Google Wallet le
              reçoivent. Un message par semaine au plus, jamais entre 21 h et 9 h.
            </p>
          </Surface>

          {state.nextAllowedAt ? (
            <Feedback tone="warning">
              {`Un message est déjà parti cette semaine. Prochain envoi possible : ${formatDate(state.nextAllowedAt)}.`}
            </Feedback>
          ) : (
            <form onSubmit={review} style={{ display: 'grid', gap: spacing.md }}>
              <label>
                Titre ({length(header)}/{headerLimit})
                <input
                  aria-label="Titre du message"
                  value={header}
                  maxLength={headerLimit + 10}
                  placeholder="Offre du jour"
                  onChange={(event) => {
                    setConfirming(false);
                    setHeader(event.target.value);
                  }}
                  style={fieldStyle}
                />
              </label>
              <label>
                Texte ({length(body)}/{bodyLimit})
                <textarea
                  aria-label="Texte du message"
                  value={body}
                  rows={4}
                  maxLength={bodyLimit + 20}
                  placeholder="Un café offert pour deux achetés, aujourd’hui seulement."
                  onChange={(event) => {
                    setConfirming(false);
                    setBody(event.target.value);
                  }}
                  style={fieldStyle}
                />
              </label>
              {header.trim() || body.trim() ? (
                <figure
                  aria-label="Aperçu du message"
                  style={{
                    margin: 0,
                    padding: spacing.md,
                    borderRadius: radii.lg,
                    background: colors.background,
                    border: `1px solid ${colors.border}`,
                  }}
                >
                  <strong style={{ display: 'block' }}>{header.trim()}</strong>
                  <span>{body.trim()}</span>
                </figure>
              ) : null}
              {confirming ? (
                <Surface>
                  <p style={{ marginBlockStart: 0 }}>
                    {`Envoyer ce message à ${state.audience} client${state.audience > 1 ? 's' : ''} ? Vous ne pourrez plus en envoyer pendant 7 jours.`}
                  </p>
                  <div style={{ display: 'flex', gap: spacing.sm, flexWrap: 'wrap' }}>
                    <Button type="button" disabled={pending} onClick={() => void send()}>
                      {pending ? 'Envoi…' : 'Confirmer l’envoi'}
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={pending}
                      onClick={() => setConfirming(false)}
                    >
                      Modifier
                    </Button>
                  </div>
                </Surface>
              ) : (
                <div>
                  <Button type="submit" disabled={!valid || state.audience === 0}>
                    Envoyer le message
                  </Button>
                </div>
              )}
            </form>
          )}
          {message ? <Feedback tone={message.tone}>{message.text}</Feedback> : null}

          <Surface>
            <h2 style={{ fontSize: typography.size.headingSmall, marginBlockStart: 0 }}>
              Derniers messages
            </h2>
            {state.items.length === 0 ? (
              <p style={{ marginBlockEnd: 0 }}>Aucun message envoyé pour le moment.</p>
            ) : (
              <ul
                style={{
                  margin: 0,
                  paddingInlineStart: spacing.lg,
                  display: 'grid',
                  gap: spacing.sm,
                }}
              >
                {state.items.map((item) => (
                  <li key={item.id}>
                    <strong>{item.header}</strong> — {item.body}
                    <br />
                    <span style={{ fontSize: typography.size.label }}>
                      {`${formatDate(item.createdAt)} · ${item.delivered} reçu${item.delivered > 1 ? 's' : ''} sur ${item.recipients}`}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Surface>
        </>
      )}
    </div>
  );
}
