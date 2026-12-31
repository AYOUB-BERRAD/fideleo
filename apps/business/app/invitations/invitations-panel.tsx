'use client';

import {
  customerContactAttestation,
  customerContactsPerImport,
  type CustomerContact,
  type CustomerContactsResponse,
  type CustomerContactStatus,
  type ImportCustomerContactsResponse,
} from '@fideleo/contracts';
import { Button, Feedback, LoadingState } from '@fideleo/ui-web';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ContactFileError,
  decodeContactFile,
  guessContactColumns,
  invitationUrl,
  readContacts,
  readContactTable,
  type ContactColumns,
} from './_lib/contact-file';
import styles from './invitations.module.css';

export interface InvitationStore {
  storeId: string;
  storeName: string;
  merchantName: string;
  /** null : magasin absent de l'annuaire, son lien d'adhésion ne marche pas encore. */
  joinUrl: string | null;
  publishHref: string;
}

type NewContact = Pick<CustomerContact, 'name' | 'phone'>;

export interface InvitationsTransport {
  list(input: {
    tenantId: string;
    status: CustomerContactStatus;
    cursor: string | null;
  }): Promise<CustomerContactsResponse>;
  import(input: {
    tenantId: string;
    contacts: NewContact[];
    attestation: true;
  }): Promise<ImportCustomerContactsResponse>;
  setStatus(input: {
    tenantId: string;
    contactId: string;
    status: CustomerContactStatus;
  }): Promise<unknown>;
  remove(
    input: { tenantId: string; contactId: string } | { tenantId: string; all: true },
  ): Promise<unknown>;
}

async function request<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    cache: 'no-store',
    ...(body === undefined
      ? {}
      : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    // Le clic ouvre WhatsApp : la demande doit aboutir même si la page passe au second plan.
    keepalive: method === 'PATCH',
  });
  const payload = (await response.json().catch(() => null)) as (T & { detail?: string }) | null;
  if (!response.ok || !payload) throw new Error(payload?.detail ?? `Erreur ${response.status}.`);
  return payload;
}

const api = '/invitations/api';
export const browserInvitationsTransport: InvitationsTransport = {
  list: ({ tenantId, status, cursor }) =>
    request(`${api}?${new URLSearchParams({ tenantId, status, ...(cursor ? { cursor } : {}) })}`),
  import: (input) => request(api, 'POST', input),
  setStatus: (input) => request(api, 'PATCH', input),
  remove: (input) => request(api, 'DELETE', input),
};

const plural = (count: number, one: string, many: string) =>
  `${count.toLocaleString('fr-FR')} ${count > 1 ? many : one}`;
const day = (value: string) =>
  new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long' }).format(new Date(value));
const failure = (error: unknown) =>
  error instanceof Error ? error.message : 'Connexion indisponible. Réessayez.';
/** +212612345678 se lit 06 12 34 56 78. */
const readable = (phone: string) =>
  phone.startsWith('+212') ? `0${phone.slice(4)}`.replace(/(\d{2})(?=\d)/gu, '$1 ') : phone;

type Notice = { tone: 'success' | 'warning'; text: string; undo?: CustomerContact };

export function InvitationsPanel({
  tenantId,
  stores,
  transport = browserInvitationsTransport,
}: {
  tenantId: string;
  stores: InvitationStore[];
  transport?: InvitationsTransport;
}) {
  const [status, setStatus] = useState<CustomerContactStatus>('PENDING');
  const [page, setPage] = useState<CustomerContactsResponse | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const published = stores.filter((store) => store.joinUrl);
  const [storeId, setStoreId] = useState(published[0]?.storeId ?? '');
  const store = published.find((item) => item.storeId === storeId);
  const generation = useRef(0);

  const load = useCallback(
    async (wanted: CustomerContactStatus, cursor: string | null = null) => {
      const current = ++generation.current;
      try {
        const next = await transport.list({ tenantId, status: wanted, cursor });
        if (current !== generation.current) return;
        setPage((previous) =>
          cursor && previous ? { ...next, items: [...previous.items, ...next.items] } : next,
        );
      } catch (error) {
        if (current === generation.current) setNotice({ tone: 'warning', text: failure(error) });
      }
    },
    [tenantId, transport],
  );

  useEffect(() => {
    void load(status);
    return () => {
      generation.current += 1;
    };
  }, [load, status]);

  async function act(operation: () => Promise<unknown>, success: Notice | null) {
    setBusy(true);
    setNotice(null);
    setConfirming(null);
    try {
      await operation();
      setNotice(success);
    } catch (error) {
      setNotice({ tone: 'warning', text: failure(error) });
    } finally {
      await load(status);
      setBusy(false);
    }
  }

  const label = (contact: CustomerContact) => contact.name ?? readable(contact.phone);
  const change = (contact: CustomerContact, next: CustomerContactStatus, success: Notice) =>
    act(() => transport.setStatus({ tenantId, contactId: contact.id, status: next }), success);

  if (!page)
    return notice ? (
      <div className={styles.panel}>
        <Feedback tone={notice.tone}>{notice.text}</Feedback>
        <div>
          <Button
            variant="secondary"
            onClick={() => {
              setNotice(null);
              void load(status);
            }}
          >
            Réessayer
          </Button>
        </div>
      </div>
    ) : (
      <LoadingState title="Chargement de votre liste" />
    );

  const { counts, enabled } = page;
  const kept = counts.pending + counts.invited;
  const tabs = [
    ['PENDING', 'À inviter', counts.pending],
    ['INVITED', 'Invités', counts.invited],
    ['OPTED_OUT', 'Ne plus contacter', counts.optedOut],
  ] as const;
  const empty = {
    PENDING: 'Personne à inviter pour le moment.',
    INVITED: 'Aucune invitation envoyée pour le moment.',
    OPTED_OUT: 'Personne n’a refusé vos messages.',
  }[status];

  return (
    <div className={styles.panel}>
      {enabled ? (
        <ImportForm
          tenantId={tenantId}
          transport={transport}
          onImported={(text) => {
            setNotice({ tone: 'success', text });
            if (status === 'PENDING') void load('PENDING');
            else setStatus('PENDING');
          }}
        />
      ) : (
        <Feedback tone="warning" heading="Bientôt disponible">
          L’import de clients et les invitations ne sont pas encore ouverts.
        </Feedback>
      )}

      {notice ? (
        <Feedback tone={notice.tone}>
          {notice.text}
          {notice.undo ? (
            <>
              {' '}
              <button
                type="button"
                className={`console-plain ${styles.link}`}
                disabled={busy}
                onClick={() =>
                  void change(notice.undo!, 'PENDING', {
                    tone: 'success',
                    text: `${label(notice.undo!)} est de nouveau à inviter.`,
                  })
                }
              >
                Message pas envoyé ? Remettre à inviter
              </button>
            </>
          ) : null}
        </Feedback>
      ) : null}

      <section className={styles.card} aria-labelledby="invitation-list" aria-busy={busy}>
        <h2 id="invitation-list">Ma liste</h2>
        <div className={styles.tabs} role="group" aria-label="Filtrer la liste">
          {tabs.map(([value, title, total]) => (
            <button
              key={value}
              type="button"
              className="console-plain"
              aria-pressed={status === value}
              onClick={() => {
                setNotice(null);
                setConfirming(null);
                setStatus(value);
              }}
            >
              {title} ({total.toLocaleString('fr-FR')})
            </button>
          ))}
        </div>

        {status === 'PENDING' && counts.pending > 0 && enabled ? (
          published.length === 0 ? (
            <Feedback tone="warning">
              Publiez d’abord un magasin dans l’annuaire : sans cela, le lien de l’invitation ne
              fonctionne pas.{' '}
              {stores[0] ? <a href={stores[0].publishHref}>Publier le magasin</a> : null}
            </Feedback>
          ) : (
            <>
              {published.length > 1 ? (
                <label className={styles.field}>
                  Magasin de l’invitation
                  <select value={storeId} onChange={(event) => setStoreId(event.target.value)}>
                    {published.map((item) => (
                      <option key={item.storeId} value={item.storeId}>
                        {item.storeName}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              <p className={styles.hint}>
                WhatsApp s’ouvre avec le message prêt : relisez-le, puis envoyez-le. Invitez par
                petits groupes, car WhatsApp peut bloquer un numéro qui écrit à beaucoup de monde
                d’un coup. Si quelqu’un répond STOP, choisissez « Ne plus contacter ».
              </p>
            </>
          )
        ) : null}

        {page.items.length === 0 ? (
          <p>{empty}</p>
        ) : (
          <ul className={styles.list}>
            {page.items.map((contact) => (
              <li key={contact.id}>
                <div className={styles.person}>
                  <strong dir="auto">{label(contact)}</strong>
                  <span>
                    {contact.name ? <span dir="ltr">{readable(contact.phone)}</span> : null}
                    {contact.name && contact.invitedAt ? ' · ' : ''}
                    {contact.status === 'INVITED' && contact.invitedAt
                      ? `invité le ${day(contact.invitedAt)}`
                      : ''}
                  </span>
                </div>
                {contact.status === 'OPTED_OUT' ? null : confirming === contact.id ? (
                  <div className={styles.actions}>
                    <span>Définitif : cette personne ne pourra plus être invitée.</span>
                    <Button
                      variant="danger"
                      disabled={busy}
                      onClick={() =>
                        void change(contact, 'OPTED_OUT', {
                          tone: 'success',
                          text: `${label(contact)} ne sera plus invité, même après un nouvel import.`,
                        })
                      }
                    >
                      Confirmer
                    </Button>
                    <Button variant="secondary" onClick={() => setConfirming(null)}>
                      Annuler
                    </Button>
                  </div>
                ) : (
                  <div className={styles.actions}>
                    {contact.status === 'PENDING' && enabled && store?.joinUrl ? (
                      <a
                        className={styles.invite}
                        href={invitationUrl(contact, store.merchantName, store.joinUrl)}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`Inviter ${label(contact)} sur WhatsApp`}
                        onClick={() =>
                          void change(contact, 'INVITED', {
                            tone: 'success',
                            text: `${label(contact)} est dans « Invités ».`,
                            undo: contact,
                          })
                        }
                      >
                        Inviter sur WhatsApp
                      </a>
                    ) : null}
                    {contact.status === 'INVITED' ? (
                      <button
                        type="button"
                        className={`console-plain ${styles.link}`}
                        disabled={busy}
                        onClick={() =>
                          void change(contact, 'PENDING', {
                            tone: 'success',
                            text: `${label(contact)} est de nouveau à inviter.`,
                          })
                        }
                      >
                        Remettre à inviter
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className={`console-plain ${styles.link}`}
                      aria-label={`Ne plus contacter ${label(contact)}`}
                      disabled={busy}
                      onClick={() => setConfirming(contact.id)}
                    >
                      Ne plus contacter
                    </button>
                    <button
                      type="button"
                      className={`console-plain ${styles.link}`}
                      aria-label={`Supprimer ${label(contact)}`}
                      disabled={busy}
                      onClick={() =>
                        void act(() => transport.remove({ tenantId, contactId: contact.id }), {
                          tone: 'success',
                          text: `${label(contact)} est supprimé de votre liste.`,
                        })
                      }
                    >
                      Supprimer
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {page.nextCursor ? (
          <div>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => void load(status, page.nextCursor)}
            >
              Afficher la suite
            </Button>
          </div>
        ) : null}

        <p className={styles.hint}>
          Chaque contact est supprimé automatiquement 90 jours après son import. Un refus est gardé,
          sans le nom, pour ne plus jamais écrire à cette personne.
        </p>
        {kept > 0 ? (
          confirming === 'all' ? (
            <div className={styles.actions}>
              <span>Supprimer {plural(kept, 'contact', 'contacts')} ? Les refus sont gardés.</span>
              <Button
                variant="danger"
                disabled={busy}
                onClick={() =>
                  void act(() => transport.remove({ tenantId, all: true }), {
                    tone: 'success',
                    text: 'Votre liste est vide.',
                  })
                }
              >
                Tout supprimer
              </Button>
              <Button variant="secondary" onClick={() => setConfirming(null)}>
                Annuler
              </Button>
            </div>
          ) : (
            <div>
              <button
                type="button"
                className={`console-plain ${styles.link}`}
                onClick={() => setConfirming('all')}
              >
                Supprimer toute la liste
              </button>
            </div>
          )
        ) : null}
      </section>
    </div>
  );
}

function ImportForm({
  tenantId,
  transport,
  onImported,
}: {
  tenantId: string;
  transport: InvitationsTransport;
  onImported: (summary: string) => void;
}) {
  const [text, setText] = useState('');
  const [rows, setRows] = useState<string[][]>([]);
  const [columns, setColumns] = useState<ContactColumns | null>(null);
  const [attested, setAttested] = useState(false);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState<string | null>(null);

  function read(value: string) {
    const table = readContactTable(value);
    const guess = guessContactColumns(table);
    setText(value);
    setRows(table);
    setColumns(guess);
    setAttested(false);
    setError(
      value.trim() && !guess
        ? 'Aucun numéro de téléphone lisible dans cette liste. Exemple attendu : 06 12 34 56 78.'
        : '',
    );
  }

  async function open(file: File | undefined) {
    if (!file) return;
    try {
      read(decodeContactFile(new Uint8Array(await file.arrayBuffer())));
    } catch (cause) {
      read('');
      setError(
        cause instanceof ContactFileError ? cause.message : 'Ce fichier ne peut pas être lu.',
      );
    }
  }

  const result = columns ? readContacts(rows, columns) : null;
  const total = result?.contacts.length ?? 0;
  const width = Math.max(0, ...rows.map((row) => row.length));
  const columnName = (index: number) => {
    const example = rows.map((row) => row[index]).find(Boolean) ?? '';
    return `Colonne ${index + 1}${example ? ` (${example.slice(0, 24)})` : ''}`;
  };

  async function submit() {
    if (!result || !attested) return;
    setError('');
    const sum = { added: 0, alreadyKnown: 0, optedOut: 0 };
    try {
      for (let start = 0; start < total; start += customerContactsPerImport) {
        setProgress(
          `Import… ${start.toLocaleString('fr-FR')} sur ${total.toLocaleString('fr-FR')}`,
        );
        const part = await transport.import({
          tenantId,
          contacts: result.contacts.slice(start, start + customerContactsPerImport),
          attestation: true,
        });
        sum.added += part.added;
        sum.alreadyKnown += part.alreadyKnown;
        sum.optedOut += part.optedOut;
      }
      read('');
      onImported(
        [
          `${plural(sum.added, 'client ajouté', 'clients ajoutés')} à votre liste.`,
          sum.alreadyKnown ? `${plural(sum.alreadyKnown, 'y était', 'y étaient')} déjà.` : '',
          sum.optedOut
            ? `${plural(sum.optedOut, 'personne a', 'personnes ont')} refusé vos messages et ${sum.optedOut > 1 ? 'restent exclues' : 'reste exclue'}.`
            : '',
        ]
          .filter(Boolean)
          .join(' '),
      );
    } catch (cause) {
      // Réessayer est sans risque : un numéro déjà importé n'est jamais ajouté deux fois.
      setError(
        `${failure(cause)}${sum.added ? ` ${plural(sum.added, 'client a déjà été ajouté', 'clients ont déjà été ajoutés')} : vous pouvez réessayer sans créer de doublon.` : ''}`,
      );
    } finally {
      setProgress(null);
    }
  }

  return (
    <section className={styles.card} aria-labelledby="invitation-import">
      <h2 id="invitation-import">Importer une liste</h2>
      <p className={styles.hint}>
        Seuls le nom et le téléphone sont enregistrés. Le reste du fichier ne quitte pas cet
        appareil.
      </p>
      <label className={styles.field}>
        Fichier CSV
        <input
          type="file"
          accept=".csv,.txt,.tsv,text/csv,text/plain"
          onChange={(event) => {
            void open(event.target.files?.[0]);
            // Permet de choisir de nouveau le même fichier après une correction.
            event.target.value = '';
          }}
        />
      </label>
      <label className={styles.field}>
        Ou collez vos cellules Excel ou Google Sheets
        <textarea
          rows={4}
          value={text}
          placeholder={'Nadia\t06 12 34 56 78'}
          onChange={(event) => read(event.target.value)}
        />
      </label>

      {error ? <Feedback tone="error">{error}</Feedback> : null}

      {columns && result ? (
        <>
          {width > 1 ? (
            <div className={styles.columns}>
              <label className={styles.field}>
                Colonne du téléphone
                <select
                  value={columns.phone}
                  onChange={(event) =>
                    setColumns({ ...columns, phone: Number(event.target.value) })
                  }
                >
                  {Array.from({ length: width }, (_, index) => (
                    <option key={index} value={index}>
                      {columnName(index)}
                    </option>
                  ))}
                </select>
              </label>
              <label className={styles.field}>
                Colonne du nom
                <select
                  value={columns.name ?? ''}
                  onChange={(event) =>
                    setColumns({
                      ...columns,
                      name: event.target.value === '' ? null : Number(event.target.value),
                    })
                  }
                >
                  <option value="">Sans nom</option>
                  {Array.from({ length: width }, (_, index) => (
                    <option key={index} value={index}>
                      {columnName(index)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          ) : null}
          <div role="status">
            <strong>{plural(total, 'client prêt', 'clients prêts')} à importer</strong>
            {result.duplicates ? ` · ${plural(result.duplicates, 'doublon', 'doublons')}` : ''}
            {result.rejected.length
              ? ` · ${plural(result.rejected.length, 'ligne ignorée', 'lignes ignorées')}`
              : ''}
          </div>
          <ul className={styles.preview} aria-label="Aperçu des premiers clients">
            {result.contacts.slice(0, 5).map((contact) => (
              <li key={contact.phone}>
                <span dir="auto">{contact.name ?? 'Sans nom'}</span>
                <span dir="ltr">{readable(contact.phone)}</span>
              </li>
            ))}
          </ul>
          {result.rejected.length ? (
            <details>
              <summary>Voir les lignes ignorées</summary>
              <ul>
                {result.rejected.slice(0, 20).map(({ line, value }) => (
                  <li key={line}>{`Ligne ${line} : ${value.slice(0, 60)}`}</li>
                ))}
              </ul>
              {result.rejected.length > 20 ? <p>Les 20 premières sont affichées.</p> : null}
            </details>
          ) : null}
          <label className={styles.check}>
            <input
              type="checkbox"
              checked={attested}
              onChange={(event) => setAttested(event.target.checked)}
            />
            <span>{customerContactAttestation.text}</span>
          </label>
          <div>
            <Button
              disabled={!attested || total === 0 || progress !== null}
              onClick={() => void submit()}
            >
              {progress ?? `Importer ${plural(total, 'client', 'clients')}`}
            </Button>
          </div>
        </>
      ) : null}
    </section>
  );
}
