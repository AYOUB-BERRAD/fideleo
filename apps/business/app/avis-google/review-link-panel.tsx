'use client';

import { colors, spacing, typography } from '@fideleo/design-tokens';
import { Button, EmptyState, Feedback, LoadingState, Surface } from '@fideleo/ui-web';
import { useEffect, useState, type FormEvent } from 'react';
import { NoBusinessState } from '../components/no-business-state';
import type { OperationContext } from '../operations/operations-console';

/** Lien d'avis Google par magasin, proposé de façon neutre sur la carte Wallet (FID-86). */
export interface ReviewLinkTransport {
  contexts(): Promise<{ contexts: OperationContext[] }>;
  read(tenantId: string, storeId: string): Promise<{ googleReviewUrl: string | null }>;
  save(input: {
    tenantId: string;
    storeId: string;
    googleReviewUrl: string | null;
  }): Promise<{ googleReviewUrl: string | null }>;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, cache: 'no-store' });
  const payload = (await response.json().catch(() => null)) as (T & { detail?: string }) | null;
  if (!response.ok || !payload) throw new Error(payload?.detail ?? `Erreur ${response.status}.`);
  return payload;
}

export const browserReviewLinkTransport: ReviewLinkTransport = {
  contexts: () => request('/caisses/api/contexts'),
  read: (tenantId, storeId) =>
    request(
      `/avis-google/api?tenantId=${encodeURIComponent(tenantId)}&storeId=${encodeURIComponent(storeId)}`,
    ),
  save: (input) =>
    request('/avis-google/api', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    }),
};

export function ReviewLinkPanel({
  transport = browserReviewLinkTransport,
}: {
  transport?: ReviewLinkTransport;
}) {
  const [managed, setManaged] = useState<OperationContext[] | null>(null);
  const [noBusiness, setNoBusiness] = useState(false);
  const [selection, setSelection] = useState<{ tenantId: string; storeId: string } | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'warning'; text: string } | null>(
    null,
  );

  useEffect(() => {
    transport
      .contexts()
      .then(({ contexts }) => {
        const allowed = contexts.filter(
          (context) => context.role === 'OWNER' || context.role === 'MANAGER',
        );
        setNoBusiness(contexts.length === 0);
        setManaged(allowed);
        const first = allowed[0];
        const store = first?.stores[0];
        if (first && store) setSelection({ tenantId: first.tenantId, storeId: store.storeId });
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
    if (!selection) return;
    let current = true;
    setLink(null);
    setDraft('');
    transport
      .read(selection.tenantId, selection.storeId)
      .then((value) => {
        if (!current) return;
        setLink(value.googleReviewUrl);
        setDraft(value.googleReviewUrl ?? '');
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
  }, [selection, transport]);

  async function save(value: string | null) {
    if (!selection) return;
    setPending(true);
    setMessage(null);
    try {
      const saved = await transport.save({ ...selection, googleReviewUrl: value });
      setLink(saved.googleReviewUrl);
      setDraft(saved.googleReviewUrl ?? '');
      setMessage({
        tone: 'success',
        text: saved.googleReviewUrl
          ? 'Lien enregistré. Les cartes Wallet se mettent à jour dans les minutes qui viennent.'
          : 'Lien retiré des cartes Wallet.',
      });
    } catch (error) {
      setMessage({
        tone: 'warning',
        text: error instanceof Error ? error.message : 'Enregistrement impossible.',
      });
    } finally {
      setPending(false);
    }
  }

  if (!managed) return <LoadingState title="Chargement de vos magasins" />;
  if (noBusiness) return <NoBusinessState />;
  if (managed.length === 0)
    return (
      <EmptyState
        title="Réservé au propriétaire et aux managers"
        description={message?.text ?? 'Seuls le propriétaire et les managers modifient un magasin.'}
      />
    );

  return (
    <div style={{ color: colors.textPrimary, display: 'grid', gap: spacing.lg }}>
      <Surface elevated>
        <form
          onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            void save(draft.trim() || null);
          }}
          style={{ display: 'grid', gap: spacing.md }}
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
          <label>
            Lien d’avis Google
            <input
              aria-label="Lien d'avis Google"
              type="url"
              inputMode="url"
              maxLength={500}
              placeholder="https://g.page/r/…/review"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
            />
          </label>
          <p style={{ margin: 0, fontSize: typography.size.label }}>
            Dans votre fiche Google (Google Business Profile), choisissez « Demander des avis » et
            copiez le lien proposé.
          </p>
          <div style={{ display: 'flex', gap: spacing.sm, flexWrap: 'wrap' }}>
            <Button type="submit" disabled={pending || !selection}>
              {pending ? 'Enregistrement…' : 'Enregistrer le lien'}
            </Button>
            {link ? (
              <Button
                type="button"
                variant="secondary"
                disabled={pending}
                onClick={() => void save(null)}
              >
                Retirer le lien
              </Button>
            ) : null}
          </div>
        </form>
        {message ? <Feedback tone={message.tone}>{message.text}</Feedback> : null}
      </Surface>

      <Surface>
        <h2 style={{ fontSize: typography.size.headingSmall, marginBlockStart: 0 }}>
          Ce que voient vos clients
        </h2>
        <p>
          Après leur premier passage en caisse, vos clients voient sur leur carte Wallet le lien «
          Donner votre avis sur Google », vers le magasin de leur dernière visite.
        </p>
        <p>
          La demande est la même pour tous : Google interdit de récompenser un avis ou de ne le
          demander qu’aux clients contents. Fideleo ne donne donc ni point ni cadeau contre un avis,
          et ne sait pas si un avis a été publié.
        </p>
      </Surface>
    </div>
  );
}
