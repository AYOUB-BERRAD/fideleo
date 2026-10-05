'use client';
import { useEffect, useRef, useState } from 'react';
import {
  crmAuditKinds,
  type CreateCrmExport,
  type CrmExportJob,
  type CrmAuditEvent,
  type CrmPolicy,
} from '@fideleo/contracts';
const date = (value: string) => new Date(value).toLocaleString('fr-FR');
const statusLabel = {
  QUEUED: 'En attente',
  PROCESSING: 'Préparation',
  READY: 'Prêt',
  FAILED: 'Échec',
  EXPIRED: 'Expiré',
};
const eventLabel: Record<CrmAuditEvent['kind'], string> = {
  CRM_LIST: 'Liste clients consultée',
  CRM_PROFILE: 'Fiche consultée',
  CRM_TIMELINE: 'Historique consulté',
  CRM_NOTES: 'Notes consultées',
  SEGMENT_PREVIEW: 'Segment prévisualisé',
  NOTE_CREATED: 'Note créée',
  NOTE_UPDATED: 'Note modifiée',
  EXPORT_REQUESTED: 'Export demandé',
  EXPORT_PREPARED: 'Export préparé',
  EXPORT_FAILED: 'Préparation échouée',
  EXPORT_DOWNLOADED: 'Téléchargement autorisé',
};
class RequestError extends Error {
  constructor(readonly status: number) {
    super(
      status === 403 || status === 401
        ? 'Votre accès a changé. Rechargez votre session.'
        : status === 410
          ? 'Cet export a expiré. Préparez une nouvelle demande.'
          : status === 404
            ? 'Cette ressource n’est plus accessible.'
            : status === 412
              ? 'Le segment a changé. Rechargez sa version avant de l’exporter.'
              : status === 422
                ? 'La demande dépasse les limites ou contient un champ invalide.'
                : status === 409
                  ? 'Cet export n’est pas prêt ou la demande a changé.'
                  : 'Connexion indisponible. Réessayez.',
    );
  }
}
async function read<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, cache: 'no-store' });
  if (!response.ok) throw new RequestError(response.status);
  return response.json() as Promise<T>;
}
export function CrmGovernanceConsole({
  tenantId,
  initialSource,
}: {
  tenantId: string;
  initialSource?: CreateCrmExport;
}) {
  const [policy, setPolicy] = useState<CrmPolicy | null>(null),
    [jobs, setJobs] = useState<CrmExportJob[]>([]),
    [events, setEvents] = useState<CrmAuditEvent[]>([]),
    [jobCursor, setJobCursor] = useState<string | null>(null),
    [auditCursor, setAuditCursor] = useState<string | null>(null),
    [kind, setKind] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const generation = useRef(0),
    requestKey = useRef<string | null>(null),
    root = `/audit/api`,
    query = `tenantId=${encodeURIComponent(tenantId)}`;
  function clear() {
    setPolicy(null);
    setJobs([]);
    setEvents([]);
    setJobCursor(null);
    setAuditCursor(null);
  }
  function fail(cause: unknown) {
    if (cause instanceof RequestError && [401, 403, 404].includes(cause.status)) clear();
    setError(cause instanceof Error ? cause.message : 'Connexion indisponible.');
  }
  async function load() {
    const current = ++generation.current;
    setBusy(true);
    setError('');
    clear();
    try {
      const value = await read<CrmPolicy>(`${root}/policy?${query}`);
      const exports = await read<{ items: CrmExportJob[]; nextCursor: string | null }>(
        `${root}/exports?${query}`,
      );
      const audit = value.canReadAudit
        ? await read<{ items: CrmAuditEvent[]; nextCursor: string | null }>(
            `${root}/audit?${query}${kind ? `&kind=${kind}` : ''}`,
          )
        : null;
      if (current === generation.current) {
        setPolicy(value);
        setJobs(exports.items);
        setJobCursor(exports.nextCursor);
        setEvents(audit?.items ?? []);
        setAuditCursor(audit?.nextCursor ?? null);
      }
    } catch (cause) {
      if (current === generation.current) fail(cause);
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }
  useEffect(() => {
    void load();
    return () => {
      generation.current++;
    };
  }, [tenantId, kind]);
  async function create() {
    if (!initialSource) return;
    const current = generation.current;
    setBusy(true);
    setError('');
    setNotice('');
    requestKey.current ??= crypto.randomUUID();
    try {
      await read<CrmExportJob>(`${root}/exports?${query}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': requestKey.current },
        body: JSON.stringify(initialSource),
      });
      if (current === generation.current) {
        requestKey.current = null;
        setNotice('Demande enregistrée. Actualisez pour suivre sa préparation.');
        await load();
      }
    } catch (cause) {
      if (current === generation.current) fail(cause);
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }
  async function more(audit: boolean) {
    const cursor = audit ? auditCursor : jobCursor;
    if (!cursor) return;
    const current = generation.current;
    setBusy(true);
    setError('');
    try {
      const page = await read<{
        items: CrmExportJob[] | CrmAuditEvent[];
        nextCursor: string | null;
      }>(
        `${root}/${audit ? 'audit' : 'exports'}?${query}&cursor=${encodeURIComponent(cursor)}${audit && kind ? `&kind=${kind}` : ''}`,
      );
      if (current === generation.current) {
        if (audit) {
          setEvents((previous) => [...previous, ...(page.items as CrmAuditEvent[])]);
          setAuditCursor(page.nextCursor);
        } else {
          setJobs((previous) => [...previous, ...(page.items as CrmExportJob[])]);
          setJobCursor(page.nextCursor);
        }
      }
    } catch (cause) {
      if (current === generation.current) fail(cause);
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }
  async function download(item: CrmExportJob) {
    const current = generation.current;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch(`${root}/exports/${item.id}/download?${query}`, {
        cache: 'no-store',
      });
      if (!response.ok) throw new RequestError(response.status);
      const blob = await response.blob();
      if (current !== generation.current) return;
      const url = URL.createObjectURL(blob),
        link = document.createElement('a');
      link.href = url;
      link.download = `fideleo-crm-${item.id}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice('Téléchargement préparé avec les données actuellement autorisées.');
    } catch (cause) {
      if (current === generation.current) {
        fail(cause);
        setJobs((previous) =>
          previous.map((row) => (row.id === item.id ? { ...row, canDownload: false } : row)),
        );
      }
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }
  return (
    <section className="customer-console" aria-label="Gouvernance CRM" aria-busy={busy}>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <button type="button" onClick={() => void load()} disabled={busy}>
        Actualiser
      </button>
      {busy && <p role="status">Chargement…</p>}
      {policy && (
        <>
          <p>
            Accès limité à {Math.floor(policy.exportAccessSeconds / 60)} minutes · {policy.maxRows}{' '}
            clients maximum.
          </p>
          <p>
            Le contenu est recalculé au téléchargement. Aucun fichier d’export n’est conservé sur le
            serveur.
          </p>
          {initialSource ? (
            <div>
              <p>
                {initialSource.source === 'MEMBERSHIP'
                  ? 'Fiche client sélectionnée'
                  : `Segment enregistré · version ${initialSource.segmentVersion}`}
              </p>
              <button type="button" disabled={busy} onClick={() => void create()}>
                Préparer l’export minimal
              </button>
            </div>
          ) : (
            <p>Ouvrez une fiche client ou un segment enregistré pour préparer une extraction.</p>
          )}
          <h2>Exports</h2>
          {jobs.length === 0 ? (
            <p>Aucun export accessible.</p>
          ) : (
            <div className="table-scroll">
              <table>
                <caption>Le nombre préparé est recalculé au téléchargement.</caption>
                <thead>
                  <tr>
                    <th scope="col">Demandé le</th>
                    <th scope="col">État</th>
                    <th scope="col">Nombre préparé</th>
                    <th scope="col">Expiration</th>
                    <th scope="col">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {jobs.map((item) => (
                    <tr key={item.id}>
                      <td>{date(item.createdAt)}</td>
                      <td>
                        {statusLabel[item.status]}
                        {item.status === 'FAILED' && (
                          <p>
                            Préparez une nouvelle demande après vérification de votre accès et de la
                            sélection.
                          </p>
                        )}
                      </td>
                      <td>{item.preparedCount ?? '—'}</td>
                      <td>{date(item.expiresAt)}</td>
                      <td>
                        {item.canDownload ? (
                          <button type="button" disabled={busy} onClick={() => void download(item)}>
                            Télécharger
                            <span className="sr-only"> l’export du {date(item.createdAt)}</span>
                          </button>
                        ) : (
                          <span>Indisponible</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {jobCursor && (
            <button type="button" disabled={busy} onClick={() => void more(false)}>
              Exports suivants
            </button>
          )}
          {policy.canReadAudit && (
            <>
              <h2>Journal des accès</h2>
              <label htmlFor="crm-audit-kind">Type d’action</label>
              <select
                id="crm-audit-kind"
                value={kind}
                disabled={busy}
                onChange={(event) => setKind(event.target.value)}
              >
                <option value="">Toutes les actions</option>
                {crmAuditKinds.map((value) => (
                  <option key={value} value={value}>
                    {eventLabel[value]}
                  </option>
                ))}
              </select>
              <p>
                Le journal indique qu’une lecture a été autorisée ; il ne prouve pas la réception
                d’un fichier.
              </p>
              {events.length === 0 ? (
                <p>Aucune action enregistrée.</p>
              ) : (
                <ol>
                  {events.map((event) => (
                    <li key={event.id}>
                      {eventLabel[event.kind]} · {date(event.occurredAt)}
                      {event.itemCount !== null ? ` · ${event.itemCount} élément(s)` : ''}
                    </li>
                  ))}
                </ol>
              )}
              {auditCursor && (
                <button type="button" disabled={busy} onClick={() => void more(true)}>
                  Actions suivantes
                </button>
              )}
              <p>
                La conservation métier reste à valider. Aucune suppression automatique des notes ou
                journaux n’est activée.
              </p>
            </>
          )}
        </>
      )}
    </section>
  );
}
