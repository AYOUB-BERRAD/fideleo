'use client';

import { colors, spacing } from '@fideleo/design-tokens';
import type { WeeklyHours } from '@fideleo/contracts';
import { Button, EmptyState, Feedback, LoadingState, Surface } from '@fideleo/ui-web';
import { useEffect, useState, type FormEvent } from 'react';
import { NoBusinessState } from '../components/no-business-state';
import type { OperationContext } from '../operations/operations-console';
import {
  copyToOpenDays,
  hoursProblem,
  maximumIntervals,
  weekdays,
  type Weekday,
} from './_lib/week';

export interface StoreHours {
  hours: WeeklyHours;
  version: string;
}

export interface StoreHoursTransport {
  contexts(): Promise<{ contexts: OperationContext[] }>;
  read(tenantId: string, storeId: string): Promise<StoreHours>;
  save(input: StoreHours & { tenantId: string; storeId: string }): Promise<StoreHours>;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, cache: 'no-store' });
  const payload = (await response.json().catch(() => null)) as (T & { detail?: string }) | null;
  if (!response.ok || !payload) throw new Error(payload?.detail ?? `Erreur ${response.status}.`);
  return payload;
}

export const browserStoreHoursTransport: StoreHoursTransport = {
  contexts: () => request('/caisses/api/contexts'),
  read: (tenantId, storeId) =>
    request(`/horaires/api?${new URLSearchParams({ tenantId, storeId })}`),
  save: (input) =>
    request('/horaires/api', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    }),
};

const errorText = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback;

export function StoreHoursPanel({
  transport = browserStoreHoursTransport,
}: {
  transport?: StoreHoursTransport;
}) {
  const [contexts, setContexts] = useState<OperationContext[] | null>(null);
  const [selection, setSelection] = useState<{ tenantId: string; storeId: string } | null>(null);
  const [current, setCurrent] = useState<StoreHours | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'warning'; text: string } | null>(
    null,
  );

  useEffect(() => {
    transport
      .contexts()
      .then(({ contexts: all }) => {
        setContexts(all);
        const first = all.find(canManage);
        const store = first?.stores[0];
        if (first && store) setSelection({ tenantId: first.tenantId, storeId: store.storeId });
      })
      .catch((error: unknown) => {
        setMessage({ tone: 'warning', text: errorText(error, 'Accès indisponible.') });
      });
  }, [transport]);

  useEffect(() => {
    if (!selection) return;
    let active = true;
    setCurrent(null);
    transport
      .read(selection.tenantId, selection.storeId)
      .then((value) => {
        if (active) setCurrent(value);
      })
      .catch((error: unknown) => {
        if (active) setMessage({ tone: 'warning', text: errorText(error, 'Lecture impossible.') });
      });
    return () => {
      active = false;
    };
  }, [selection, transport]);

  const change = (hours: WeeklyHours) => {
    setMessage(null);
    setCurrent((value) => (value ? { ...value, hours } : value));
  };

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selection || !current) return;
    const problem = hoursProblem(current.hours);
    if (problem) {
      setMessage({ tone: 'warning', text: problem });
      return;
    }
    setPending(true);
    setMessage(null);
    try {
      setCurrent(await transport.save({ ...selection, ...current }));
      setMessage({ tone: 'success', text: 'Horaires enregistrés.' });
    } catch (error) {
      setMessage({ tone: 'warning', text: errorText(error, 'Enregistrement impossible.') });
    } finally {
      setPending(false);
    }
  }

  const notice = message ? <Feedback tone={message.tone}>{message.text}</Feedback> : null;
  if (!contexts) return notice ?? <LoadingState title="Chargement de vos magasins" />;
  if (contexts.length === 0) return <NoBusinessState />;
  const managed = contexts.filter(canManage);
  if (managed.length === 0)
    return (
      <EmptyState
        title="Réservé au propriétaire et aux managers"
        description="Seuls le propriétaire et les managers modifient un magasin."
      />
    );

  return (
    <Surface elevated>
      <form
        onSubmit={(event) => void save(event)}
        style={{ color: colors.textPrimary, display: 'grid', gap: spacing.md }}
      >
        <label>
          Magasin
          <select
            aria-label="Magasin"
            value={selection ? `${selection.tenantId}/${selection.storeId}` : ''}
            onChange={(event) => {
              const [tenantId, storeId] = event.target.value.split('/');
              setMessage(null);
              setSelection(tenantId && storeId ? { tenantId, storeId } : null);
            }}
          >
            {managed.flatMap((item) =>
              item.stores.map((store) => (
                <option key={store.storeId} value={`${item.tenantId}/${store.storeId}`}>
                  {item.tenantName} · {store.storeName}
                </option>
              )),
            )}
          </select>
        </label>
        {current ? (
          <>
            {weekdays.map(({ id, label }) => (
              <DayHours key={id} day={id} label={label} hours={current.hours} onChange={change} />
            ))}
            <div>
              <Button type="submit" loading={pending} loadingLabel="Enregistrement…">
                Enregistrer les horaires
              </Button>
            </div>
          </>
        ) : message ? null : (
          <LoadingState title="Chargement des horaires" />
        )}
        {notice}
      </form>
    </Surface>
  );
}

function canManage(context: OperationContext): boolean {
  return context.role === 'OWNER' || context.role === 'MANAGER';
}

function DayHours({
  day,
  label,
  hours,
  onChange,
}: {
  day: Weekday;
  label: string;
  hours: WeeklyHours;
  onChange: (hours: WeeklyHours) => void;
}) {
  const intervals = hours[day];
  const set = (next: WeeklyHours[Weekday]) => onChange({ ...hours, [day]: next });
  return (
    <fieldset style={{ display: 'grid', gap: spacing.sm }}>
      <legend>{label}</legend>
      <label
        style={{
          alignItems: 'center',
          display: 'flex',
          flexDirection: 'row',
          gap: spacing.sm,
          minHeight: 44,
        }}
      >
        <input
          type="checkbox"
          checked={intervals.length > 0}
          onChange={(event) =>
            set(event.target.checked ? [{ opensAt: '09:00', closesAt: '19:00' }] : [])
          }
        />
        Ouvert
      </label>
      {intervals.map((interval, index) => (
        <div key={index} style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm }}>
          {(['opensAt', 'closesAt'] as const).map((field) => (
            <label key={field}>
              {field === 'opensAt' ? 'De' : 'à'}{' '}
              <input
                type="time"
                aria-label={`${label}, plage ${index + 1}, ${field === 'opensAt' ? 'ouverture' : 'fermeture'}`}
                value={interval[field]}
                onChange={(event) =>
                  set(
                    intervals.map((entry, position) =>
                      position === index ? { ...entry, [field]: event.target.value } : entry,
                    ),
                  )
                }
              />
            </label>
          ))}
          {index > 0 ? (
            <Button
              type="button"
              variant="secondary"
              onClick={() => set(intervals.filter((_, position) => position !== index))}
            >
              Retirer
            </Button>
          ) : null}
        </div>
      ))}
      {intervals.length > 0 ? (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm }}>
          {intervals.length < maximumIntervals ? (
            <Button
              type="button"
              variant="secondary"
              onClick={() => set([...intervals, { opensAt: '', closesAt: '' }])}
            >
              Ajouter une plage (pause)
            </Button>
          ) : null}
          <Button
            type="button"
            variant="secondary"
            onClick={() => onChange(copyToOpenDays(hours, day))}
          >
            Copier sur les jours ouverts
          </Button>
        </div>
      ) : null}
    </fieldset>
  );
}
