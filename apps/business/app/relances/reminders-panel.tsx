'use client';

import { colors, radii, spacing, typography } from '@fideleo/design-tokens';
import { Button, EmptyState, Feedback, LoadingState, Surface } from '@fideleo/ui-web';
import { useEffect, useState, type FormEvent } from 'react';
import { NoBusinessState } from '../components/no-business-state';
import type { OperationContext } from '../operations/operations-console';

/** Relances Wallet automatiques (FID-88) : réglages, aperçu des textes, relances envoyées. */
export type ReminderKind = 'WELCOME' | 'REWARD_READY' | 'WINBACK' | 'BIRTHDAY';

export interface ReminderSettings {
  welcomeEnabled: boolean;
  rewardReadyEnabled: boolean;
  winbackEnabled: boolean;
  winbackDays: number;
  birthdayEnabled: boolean;
}

export interface WalletReminders {
  tenantId: string;
  settings: ReminderSettings;
  previews: { kind: Exclude<ReminderKind, 'BIRTHDAY'>; header: string; body: string }[];
  birthdayPreview: { header: string; body: string };
  sentLast30Days: { welcome: number; rewardReady: number; winback: number; birthday: number };
}

export interface RemindersTransport {
  contexts(): Promise<{ contexts: OperationContext[] }>;
  read(tenantId: string): Promise<WalletReminders>;
  save(input: { tenantId: string } & ReminderSettings): Promise<WalletReminders>;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, cache: 'no-store' });
  const payload = (await response.json().catch(() => null)) as (T & { detail?: string }) | null;
  if (!response.ok || !payload) throw new Error(payload?.detail ?? `Erreur ${response.status}.`);
  return payload;
}

export const browserRemindersTransport: RemindersTransport = {
  contexts: () => request('/caisses/api/contexts'),
  read: (tenantId) => request(`/relances/api?tenantId=${encodeURIComponent(tenantId)}`),
  save: (input) =>
    request('/relances/api', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    }),
};

const absenceChoices = [14, 21, 30, 45, 60, 90, 120, 180];

const kinds: {
  kind: ReminderKind;
  field: 'welcomeEnabled' | 'rewardReadyEnabled' | 'winbackEnabled' | 'birthdayEnabled';
  count: 'welcome' | 'rewardReady' | 'winback' | 'birthday';
  title: string;
  when: string;
}[] = [
  {
    kind: 'WELCOME',
    field: 'welcomeEnabled',
    count: 'welcome',
    title: 'Bienvenue',
    when: 'Quelques minutes après l’ajout de la carte au téléphone.',
  },
  {
    kind: 'REWARD_READY',
    field: 'rewardReadyEnabled',
    count: 'rewardReady',
    title: 'Récompense prête',
    when: 'Dès qu’une récompense est disponible, une fois par récompense.',
  },
  {
    kind: 'WINBACK',
    field: 'winbackEnabled',
    count: 'winback',
    title: 'Client absent',
    when: 'Quand le client n’est pas revenu depuis le délai choisi, une fois par absence.',
  },
  {
    kind: 'BIRTHDAY',
    field: 'birthdayEnabled',
    count: 'birthday',
    title: 'Anniversaire',
    when: 'Le jour de l’anniversaire, seulement pour les clients qui ont donné leur date et leur accord en rejoignant la carte.',
  },
];

export function RemindersPanel({
  transport = browserRemindersTransport,
}: {
  transport?: RemindersTransport;
}) {
  const [managed, setManaged] = useState<OperationContext[] | null>(null);
  const [noBusiness, setNoBusiness] = useState(false);
  const [tenantId, setTenantId] = useState<string | null>(null);
  const [reminders, setReminders] = useState<WalletReminders | null>(null);
  const [draft, setDraft] = useState<ReminderSettings | null>(null);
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
    setReminders(null);
    transport
      .read(tenantId)
      .then((value) => {
        if (!current) return;
        setReminders(value);
        setDraft(value.settings);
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

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!tenantId || !draft) return;
    setPending(true);
    setMessage(null);
    try {
      const saved = await transport.save({ tenantId, ...draft });
      setReminders(saved);
      setDraft(saved.settings);
      setMessage({ tone: 'success', text: 'Réglages enregistrés.' });
    } catch (error) {
      setMessage({
        tone: 'warning',
        text: error instanceof Error ? error.message : 'Enregistrement impossible.',
      });
    } finally {
      setPending(false);
    }
  }

  if (!managed) return <LoadingState title="Chargement de vos commerces" />;
  if (noBusiness) return <NoBusinessState />;
  if (managed.length === 0)
    return (
      <EmptyState
        title="Réservé au propriétaire, aux managers et au marketing"
        description={message?.text ?? 'Votre rôle ne permet pas de régler les relances.'}
      />
    );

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

      {!reminders || !draft ? (
        message ? (
          <Feedback tone={message.tone}>{message.text}</Feedback>
        ) : (
          <LoadingState title="Chargement des relances" />
        )
      ) : (
        <form onSubmit={(event) => void save(event)} style={{ display: 'grid', gap: spacing.lg }}>
          {kinds.map(({ kind, field, count, title, when }) => {
            const preview =
              kind === 'BIRTHDAY'
                ? reminders.birthdayPreview
                : reminders.previews.find((item) => item.kind === kind);
            return (
              <Surface key={kind} elevated>
                <div style={{ display: 'grid', gap: spacing.sm }}>
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: spacing.sm,
                      fontSize: typography.size.headingSmall,
                      fontWeight: 700,
                    }}
                  >
                    <input
                      type="checkbox"
                      aria-label={`Relance ${title}`}
                      checked={draft[field]}
                      onChange={(event) => setDraft({ ...draft, [field]: event.target.checked })}
                    />
                    {title}
                  </label>
                  <p style={{ margin: 0 }}>{when}</p>
                  {kind === 'WINBACK' ? (
                    <label style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
                      Délai d’absence
                      <select
                        aria-label="Délai d'absence"
                        value={draft.winbackDays}
                        disabled={!draft.winbackEnabled}
                        onChange={(event) =>
                          setDraft({ ...draft, winbackDays: Number(event.target.value) })
                        }
                      >
                        {[...new Set([...absenceChoices, draft.winbackDays])]
                          .sort((a, b) => a - b)
                          .map((days) => (
                            <option key={days} value={days}>
                              {days} jours
                            </option>
                          ))}
                      </select>
                    </label>
                  ) : null}
                  {preview ? (
                    <figure
                      aria-label={`Aperçu ${title}`}
                      style={{
                        margin: 0,
                        padding: spacing.md,
                        borderRadius: radii.lg,
                        background: colors.background,
                        border: `1px solid ${colors.border}`,
                        opacity: draft[field] ? 1 : 0.55,
                      }}
                    >
                      <strong style={{ display: 'block' }}>{preview.header}</strong>
                      <span>{preview.body}</span>
                    </figure>
                  ) : null}
                  <p style={{ margin: 0, fontSize: typography.size.label }}>
                    Envoyées ces 30 derniers jours : {reminders.sentLast30Days[count]}
                  </p>
                </div>
              </Surface>
            );
          })}
          <div>
            <Button type="submit" disabled={pending}>
              {pending ? 'Enregistrement…' : 'Enregistrer les réglages'}
            </Button>
          </div>
          {message ? <Feedback tone={message.tone}>{message.text}</Feedback> : null}
        </form>
      )}

      <Surface>
        <h2 style={{ fontSize: typography.size.headingSmall, marginBlockStart: 0 }}>
          Comment ça marche
        </h2>
        <p>
          Le message s’affiche au dos de la carte Google Wallet et le téléphone du client sonne.
          Fideleo envoie au plus une relance par client et par jour, trois par semaine, jamais entre
          21 h et 9 h, et uniquement des messages sur sa carte : jamais de publicité.
        </p>
        <p>
          Les cartes Apple Wallet recevront les relances quand elles seront disponibles. Le client
          peut couper les notifications de votre carte depuis son téléphone.
        </p>
      </Surface>
    </div>
  );
}
