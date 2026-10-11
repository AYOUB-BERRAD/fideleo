'use client';
import { useEffect, useRef, useState } from 'react';
import styles from './campaigns-console.module.css';
import type {
  Campaign,
  CampaignList,
  CampaignPreview,
  SaveCampaign,
  SegmentList,
} from '@fideleo/contracts';
class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}
async function read<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, cache: 'no-store' });
  if (!response.ok) {
    const value = await response.json().catch(() => ({}));
    throw new RequestError(response.status, String(value.code ?? ''));
  }
  return response.json() as Promise<T>;
}
const labels: Record<Campaign['status'], string> = {
  DRAFT: 'Brouillon',
  APPROVED: 'Approuvée',
  SCHEDULED: 'Programmée',
  PREPARED: 'Prête, livraison non configurée',
  PAUSED: 'En pause',
};
const date = (value: string) => new Date(value).toLocaleString('fr-FR');
function localDate(value: string | null) {
  if (!value) return '';
  const d = new Date(value);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
export function campaignScheduledInstant(value: string, preserved: string | null) {
  if (!value) return null;
  if (preserved && localDate(preserved) === value) return preserved;
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/u.exec(value);
  if (!parts) throw new RequestError(422, 'CAMPAIGN_LOCAL_TIME_INVALID');
  const local = Date.UTC(
    Number(parts[1]),
    Number(parts[2]) - 1,
    Number(parts[3]),
    Number(parts[4]),
    Number(parts[5]),
  );
  const week = 7 * 24 * 60 * 60 * 1000;
  const offsets = new Set(
    [-week, 0, week].map((delta) => new Date(local + delta).getTimezoneOffset()),
  );
  const candidates = [...offsets]
    .map((offset) => new Date(local + offset * 60_000).toISOString())
    .filter((instant) => localDate(instant) === value);
  if (candidates.length !== 1) throw new RequestError(422, 'CAMPAIGN_LOCAL_TIME_INVALID');
  return candidates[0]!;
}
function message(error: unknown) {
  if (error instanceof RequestError) {
    if ([401, 403, 404].includes(error.status))
      return 'Campagne ou contexte inaccessible. Rechargez vos accès.';
    if (error.status === 412)
      return 'Cette campagne a changé. Votre saisie est conservée ; rechargez la version avant de continuer.';
    if (error.code === 'CAMPAIGN_AUDIENCE_LIMIT')
      return 'L’audience dépasse 1 000 candidats. Choisissez un segment plus précis.';
    if (error.code === 'CAMPAIGN_SOURCE_CHANGED')
      return 'Le segment a changé. Rechargez les segments et enregistrez une nouvelle version.';
    if (error.code === 'CAMPAIGN_LOCAL_TIME_INVALID')
      return 'Cette heure locale n’existe pas ou est ambiguë à cause du changement d’heure. Choisissez une autre heure.';
    if (error.status === 409)
      return 'L’état de la campagne a changé. Rechargez la version avant de continuer.';
    if (error.status === 422)
      return 'Vérifiez le contenu, le segment et une date future dans les 366 prochains jours.';
  }
  return 'Service indisponible. Votre saisie est conservée ; réessayez.';
}
export function CampaignsConsole({ tenantId }: { tenantId: string }) {
  const [list, setList] = useState<CampaignList | null>(null),
    [segments, setSegments] = useState<SegmentList | null>(null);
  const [selected, setSelected] = useState<Campaign | null>(null),
    [preview, setPreview] = useState<CampaignPreview | null>(null);
  const [name, setName] = useState(''),
    [subject, setSubject] = useState(''),
    [body, setBody] = useState(''),
    [source, setSource] = useState(''),
    [planned, setPlanned] = useState('');
  const [busy, setBusy] = useState(false),
    [dirty, setDirty] = useState(false),
    [stale, setStale] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [contextTenant, setContextTenant] = useState('');
  const access = useRef<string | null>(null);
  function guard(value: { accessContext: string }) {
    if (access.current !== null && access.current !== value.accessContext)
      throw new RequestError(403, 'CAMPAIGN_ACCESS_CHANGED');
    access.current = value.accessContext;
  }
  const generation = useRef(0),
    key = useRef<string | null>(null);
  const url = (suffix = '') => `/campaigns/api${suffix}?tenantId=${encodeURIComponent(tenantId)}`;
  const segmentUrl = (cursor?: string) =>
    `/segments/api?tenantId=${encodeURIComponent(tenantId)}${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`;
  function clearDraft() {
    setSelected(null);
    setPreview(null);
    setName('');
    setSubject('');
    setBody('');
    setSource('');
    setPlanned('');
    setDirty(false);
    setStale(false);
    key.current = null;
  }
  function clear() {
    access.current = null;
    setList(null);
    setSegments(null);
    setContextTenant('');
    clearDraft();
  }
  function change(write: () => void) {
    generation.current++;
    write();
    setDirty(true);
    setPreview(null);
    setNotice('');
    setError('');
    key.current = null;
  }
  async function perform(action: (apply: (write: () => void) => void) => Promise<void>) {
    const operationGeneration = ++generation.current;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action((write) => {
        if (operationGeneration === generation.current) write();
      });
    } catch (cause) {
      if (operationGeneration === generation.current) {
        setError(message(cause));
        setPreview(null);
        if (cause instanceof RequestError && [401, 403, 404].includes(cause.status)) clear();
        else if (cause instanceof RequestError && [409, 412].includes(cause.status)) setStale(true);
      }
    } finally {
      if (operationGeneration === generation.current) setBusy(false);
    }
  }
  async function reload() {
    await perform(async (apply) => {
      const [campaigns, choices] = await Promise.all([
        read<CampaignList>(url()),
        read<SegmentList>(segmentUrl()),
      ]);
      apply(() => {
        guard(campaigns);
        setList(campaigns);
        setSegments(choices);
        setContextTenant(tenantId);
        clearDraft();
      });
    });
  }
  useEffect(() => {
    clear();
    void reload();
    return () => {
      generation.current++;
    };
  }, [tenantId]);
  function loaded(value: Campaign) {
    guard(value);
    setSelected(value);
    setName(value.name);
    setSubject(value.content.subject);
    setBody(value.content.body);
    setSource(`${value.segmentId}:${value.segmentVersion}`);
    setPlanned(localDate(value.scheduledAt));
    setDirty(false);
    setStale(false);
    setPreview(null);
    key.current = null;
  }
  async function load(id: string) {
    await perform(async (apply) => {
      const value = await read<Campaign>(url('/' + id));
      apply(() => loaded(value));
    });
  }
  function payload(): SaveCampaign {
    const [segmentId = '', version = ''] = source.split(':');
    return {
      name,
      content: { subject, body },
      channel: 'EMAIL',
      segmentId,
      segmentVersion: Number(version),
      scheduledAt: campaignScheduledInstant(planned, selected?.scheduledAt ?? null),
    };
  }
  async function save() {
    await perform(async (apply) => {
      key.current ??= crypto.randomUUID();
      const value = await read<Campaign>(url(selected ? '/' + selected.id : ''), {
        method: selected ? 'PUT' : 'POST',
        headers: {
          'content-type': 'application/json',
          ...(selected
            ? { 'if-match': `"${selected.revision}"` }
            : { 'idempotency-key': key.current }),
        },
        body: JSON.stringify(payload()),
      });
      apply(() => {
        loaded(value);
        setList((old) =>
          old ? { ...old, items: [value, ...old.items.filter((x) => x.id !== value.id)] } : null,
        );
        setNotice(`Campagne enregistrée · version ${value.version}`);
      });
    });
  }
  async function evaluate() {
    await perform(async (apply) => {
      const value = await read<CampaignPreview>(url('/preview'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload()),
      });
      apply(() => {
        guard(value);
        setPreview(value);
      });
    });
  }
  async function transition(action: 'approve' | 'schedule' | 'pause') {
    if (!selected || dirty || stale) return;
    await perform(async (apply) => {
      const value = await read<Campaign>(url(`/${selected.id}/${action}`), {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'if-match': `"${selected.revision}"` },
        body: '{}',
      });
      apply(() => {
        loaded(value);
        setList((old) =>
          old ? { ...old, items: old.items.map((x) => (x.id === value.id ? value : x)) } : null,
        );
        setNotice(labels[value.status]);
      });
    });
  }
  const ready = contextTenant === tenantId && list && segments;
  const hasSource = segments?.items.some((s) => `${s.id}:${s.version}` === source);
  return (
    <section className={styles.campaigns} aria-label="Campagnes internes">
      <p className="notice">
        La livraison est désactivée. Aucun email ne sera envoyé. Les consentements seront revérifiés
        lors de la préparation.
      </p>
      <button type="button" disabled={busy} onClick={() => void reload()}>
        Recharger les campagnes et segments
      </button>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {busy && <p role="status">Chargement…</p>}
      {ready && (
        <>
          <h2>Campagnes</h2>
          <p>Lecture du {date(list.asOf)}</p>
          {list.items.length === 0 ? (
            <p>Aucune campagne.</p>
          ) : (
            <ul>
              {list.items.map((item) => (
                <li key={item.id}>
                  <button disabled={busy} onClick={() => void load(item.id)}>
                    {item.name}
                  </button>{' '}
                  · {labels[item.status]} · version {item.version}
                </li>
              ))}
            </ul>
          )}
          {list.nextAfter && (
            <button
              disabled={busy}
              onClick={() =>
                void perform(async (apply) => {
                  const more = await read<CampaignList>(url() + `&after=${list.nextAfter}`);
                  apply(() => {
                    guard(more);
                    setList((old) =>
                      old
                        ? {
                            ...more,
                            items: [
                              ...old.items,
                              ...more.items.filter((x) => !old.items.some((y) => y.id === x.id)),
                            ],
                          }
                        : more,
                    );
                  });
                })
              }
            >
              Campagnes suivantes
            </button>
          )}
          <button
            disabled={busy}
            onClick={() => {
              generation.current++;
              clearDraft();
              setError('');
              setNotice('');
            }}
          >
            Nouvelle campagne
          </button>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <fieldset disabled={busy}>
              <legend>{selected ? `Modifier ${selected.name}` : 'Composer une campagne'}</legend>
              <label htmlFor="campaign-name">Nom de la campagne</label>
              <input
                id="campaign-name"
                value={name}
                maxLength={80}
                required
                onChange={(e) => change(() => setName(e.target.value))}
              />
              <label htmlFor="campaign-segment">Segment</label>
              <select
                id="campaign-segment"
                value={source}
                required
                onChange={(e) => change(() => setSource(e.target.value))}
              >
                <option value="">Choisir un segment</option>
                {source && !hasSource && (
                  <option value={source}>
                    Version enregistrée du segment · rechargez pour actualiser
                  </option>
                )}
                {segments.items.map((item) => (
                  <option key={item.id} value={`${item.id}:${item.version}`}>
                    {item.name} · version {item.version}
                  </option>
                ))}
              </select>
              {segments.nextCursor && (
                <button
                  type="button"
                  onClick={() =>
                    void perform(async (apply) => {
                      const currentAccess = await read<CampaignList>(url());
                      let active = false;
                      apply(() => {
                        guard(currentAccess);
                        active = true;
                      });
                      if (!active) return;
                      let more: SegmentList;
                      try {
                        more = await read<SegmentList>(
                          segmentUrl(segments.nextCursor ?? undefined),
                        );
                      } catch (cause) {
                        // An expired/context-bound cursor cannot leave an old protected context visible.
                        if (cause instanceof RequestError && [409, 422].includes(cause.status))
                          throw new RequestError(403, 'SEGMENT_CONTEXT_CHANGED');
                        throw cause;
                      }
                      apply(() => {
                        guard(currentAccess);
                        setSegments((old) =>
                          old
                            ? {
                                ...more,
                                items: [
                                  ...old.items,
                                  ...more.items.filter(
                                    (x) => !old.items.some((y) => y.id === x.id),
                                  ),
                                ],
                              }
                            : more,
                        );
                      });
                    })
                  }
                >
                  Segments suivants
                </button>
              )}
              <p>Canal : email en texte simple. Préparation interne uniquement.</p>
              <label htmlFor="campaign-subject">Objet de l’email</label>
              <input
                id="campaign-subject"
                value={subject}
                maxLength={160}
                required
                onChange={(e) => change(() => setSubject(e.target.value))}
              />
              <label htmlFor="campaign-body">Message</label>
              <textarea
                id="campaign-body"
                value={body}
                maxLength={10000}
                required
                rows={7}
                onChange={(e) => change(() => setBody(e.target.value))}
              />
              <label htmlFor="campaign-time">Date de préparation (heure locale)</label>
              <input
                id="campaign-time"
                type="datetime-local"
                value={planned}
                onChange={(e) => change(() => setPlanned(e.target.value))}
              />
              <p>
                La date est incluse dans la version approuvée. La modifier exige une nouvelle
                approbation. L’approbation est limitée à 1 000 candidats.
              </p>
              <button type="button" onClick={() => void evaluate()}>
                Prévisualiser sans envoi
              </button>
              <button type="submit" disabled={stale}>
                Enregistrer le brouillon
              </button>
            </fieldset>
          </form>
          {dirty && selected && (
            <p>Modifications non enregistrées : une nouvelle approbation sera nécessaire.</p>
          )}
          {selected && (
            <section aria-label="État de la campagne">
              <h2>{labels[selected.status]}</h2>
              <p>
                Version {selected.version} · révision {selected.revision}
              </p>
              {selected.scheduledAt && <p>Préparation prévue : {date(selected.scheduledAt)}</p>}
              {selected.audienceAsOf && (
                <p>
                  {selected.audienceCount} candidats à l’approbation · {date(selected.audienceAsOf)}
                  . Ce nombre n’est pas un nombre de destinataires éligibles.
                </p>
              )}
              {selected.preparedAt && (
                <p>Préparation interne du {date(selected.preparedAt)}. Aucun envoi effectué.</p>
              )}
              <button disabled={busy} onClick={() => void load(selected.id)}>
                Recharger cette campagne
              </button>
              <button
                disabled={
                  busy ||
                  dirty ||
                  stale ||
                  !['DRAFT', 'PAUSED'].includes(selected.status) ||
                  !selected.scheduledAt
                }
                onClick={() => void transition('approve')}
              >
                Approuver et figer l’audience
              </button>
              <button
                disabled={busy || dirty || stale || selected.status !== 'APPROVED'}
                onClick={() => void transition('schedule')}
              >
                Programmer la préparation
              </button>
              <button
                disabled={
                  busy ||
                  dirty ||
                  stale ||
                  !['APPROVED', 'SCHEDULED', 'PREPARED'].includes(selected.status)
                }
                onClick={() => void transition('pause')}
              >
                Mettre en pause
              </button>
            </section>
          )}
          {preview && (
            <section aria-label="Prévisualisation de campagne">
              <h2>{preview.content.subject}</h2>
              <p style={{ whiteSpace: 'pre-wrap' }}>{preview.content.body}</p>
              <p>
                {preview.totalCandidates} candidats · lecture du {date(preview.asOf)}. Ce nombre ne
                mesure pas le consentement. Aucun envoi.
              </p>
            </section>
          )}
        </>
      )}
    </section>
  );
}
