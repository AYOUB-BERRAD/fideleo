'use client';

import {
  visibleStampColor,
  walletCardFontFaces,
  walletCardFonts,
  walletCardIconSvg,
  walletCardPatterns,
  walletCardStampIcons,
  type WalletCardDesign,
  type WalletCardDesignRequest,
  type WalletCardDesignResponse,
  type WalletCardFont,
  type WalletCardPattern,
  type WalletCardStampIcon,
} from '@fideleo/contracts';
import { Button, EmptyState, Feedback, LoadingState } from '@fideleo/ui-web';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { NoBusinessState } from '../components/no-business-state';
import type { OperationContext } from '../operations/operations-console';
import { CardPreview, type CardExample } from './card-preview';
import { readLogo } from './logo';
import styles from './ma-carte.module.css';

/** Apparence de la carte Wallet, choisie par chaque commerce (FID-114, ADR-026). */
export interface CardDesignTransport {
  contexts(): Promise<{ contexts: OperationContext[] }>;
  read(tenantId: string): Promise<WalletCardDesignResponse>;
  save(input: { tenantId: string } & WalletCardDesignRequest): Promise<WalletCardDesignResponse>;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, cache: 'no-store' });
  const payload = (await response.json().catch(() => null)) as (T & { detail?: string }) | null;
  if (!response.ok || !payload) throw new Error(payload?.detail ?? `Erreur ${response.status}.`);
  return payload;
}

export const browserCardDesignTransport: CardDesignTransport = {
  contexts: () => request('/caisses/api/contexts'),
  read: (tenantId) => request(`/ma-carte/api?tenantId=${encodeURIComponent(tenantId)}`),
  save: (input) =>
    request('/ma-carte/api', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    }),
};

const fontLabels: Record<WalletCardFont, string> = {
  AFFICHE: 'Affiche',
  ELEGANT: 'Élégant',
  MANUSCRIT: 'Manuscrit',
  MODERNE: 'Moderne',
  ROND: 'Rond',
  ARABE: 'Arabe et latin',
};
const patternLabels: Record<WalletCardPattern, string> = {
  UNI: 'Uni',
  VAGUES: 'Vagues',
  ZELLIGE: 'Zellige',
  POIS: 'Pois',
};
const iconLabels: Record<WalletCardStampIcon, string> = {
  ETOILE: 'Étoile',
  COEUR: 'Cœur',
  TASSE: 'Tasse',
  PAIN: 'Pain',
  CISEAUX: 'Ciseaux',
  VOITURE: 'Voiture',
  HALTERE: 'Haltère',
  PATTE: 'Patte',
};
const themes = [
  { name: 'Essaouira', cardColor: '#00838F', stampColor: '#FFD84D' },
  { name: 'Café', cardColor: '#3B2116', stampColor: '#F4C98B' },
  { name: 'Nuit', cardColor: '#101828', stampColor: '#7DD3FC' },
  { name: 'Forêt', cardColor: '#14532D', stampColor: '#D9F99D' },
  { name: 'Bordeaux', cardColor: '#6E1230', stampColor: '#FFC7D1' },
  { name: 'Sable', cardColor: '#F3E3C8', stampColor: '#8A3B12' },
  { name: 'Rose', cardColor: '#FBD5E0', stampColor: '#9D174D' },
  { name: 'Blanc', cardColor: '#FFFFFF', stampColor: '#04191B' },
] as const;

/** En ligne : la règle générale des champs impose sinon toute la largeur. */
const colorField = { blockSize: 44, flex: 'none', inlineSize: 52, padding: 3 } as const;

type Message = { tone: 'success' | 'warning'; text: string };

export function CardDesignPanel({
  transport = browserCardDesignTransport,
}: {
  transport?: CardDesignTransport;
}) {
  const [managed, setManaged] = useState<OperationContext[] | null>(null);
  const [noBusiness, setNoBusiness] = useState(false);
  const [tenantId, setTenantId] = useState<string | null>(null);
  const [saved, setSaved] = useState<WalletCardDesignResponse | null>(null);
  const [design, setDesign] = useState<WalletCardDesign | null>(null);
  const [logo, setLogo] = useState<string | null>(null);
  const [example, setExample] = useState<CardExample>({ mode: 'VISITS', filled: 4 });
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const file = useRef<HTMLInputElement>(null);

  function warn(error: unknown, fallback: string) {
    setMessage({ tone: 'warning', text: error instanceof Error ? error.message : fallback });
  }

  function show(value: WalletCardDesignResponse) {
    setSaved(value);
    setDesign(value.design);
    setLogo(value.logoPngBase64);
  }

  useEffect(() => {
    transport
      .contexts()
      .then(({ contexts }) => {
        const allowed = contexts.filter(
          (context) => context.role === 'OWNER' || context.role === 'MANAGER',
        );
        setNoBusiness(contexts.length === 0);
        setManaged(allowed);
        setTenantId(allowed[0]?.tenantId ?? null);
      })
      .catch((error: unknown) => {
        setManaged([]);
        warn(error, 'Accès indisponible.');
      });
  }, [transport]);

  useEffect(() => {
    if (!tenantId) return;
    let current = true;
    setSaved(null);
    setDesign(null);
    transport
      .read(tenantId)
      .then((value) => {
        if (current) show(value);
      })
      .catch((error: unknown) => {
        if (current) warn(error, 'Lecture impossible.');
      });
    return () => {
      current = false;
    };
  }, [tenantId, transport]);

  if (!managed) return <LoadingState title="Chargement de ta carte" />;
  if (noBusiness) return <NoBusinessState />;
  if (managed.length === 0)
    return (
      <EmptyState
        title="Réservé au propriétaire et aux managers"
        description={message?.text ?? 'Seuls le propriétaire et les managers modifient la carte.'}
      />
    );
  const feedback = message ? <Feedback tone={message.tone}>{message.text}</Feedback> : null;
  const business =
    managed.length > 1 ? (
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
          {managed.map((item) => (
            <option key={item.tenantId} value={item.tenantId}>
              {item.tenantName}
            </option>
          ))}
        </select>
      </label>
    ) : null;
  if (!tenantId || !saved || !design)
    return (
      <>
        {business}
        {feedback ?? <LoadingState title="Chargement de ta carte" />}
      </>
    );

  const change = (next: Partial<WalletCardDesign>) => {
    setMessage(null);
    setDesign({ ...design, ...next });
  };
  const dirty =
    saved.version === 0 ||
    logo !== saved.logoPngBase64 ||
    JSON.stringify(design) !== JSON.stringify(saved.design);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!tenantId || !saved || !design) return;
    setPending(true);
    setMessage(null);
    try {
      const logoChange = logo === saved.logoPngBase64 ? {} : { logoPngBase64: logo };
      show(await transport.save({ tenantId, ...design, ...logoChange }));
      setMessage({
        tone: 'success',
        text: 'Carte enregistrée. Les cartes de tes clients se mettent à jour dans les minutes qui viennent.',
      });
    } catch (error) {
      warn(error, 'Enregistrement impossible.');
    } finally {
      setPending(false);
    }
  }

  async function chooseLogo(chosen: File | undefined) {
    if (!chosen) return;
    setMessage(null);
    try {
      setLogo(await readLogo(chosen));
    } catch (error) {
      warn(error, 'Ce logo est illisible.');
    } finally {
      if (file.current) file.current.value = '';
    }
  }

  return (
    <div className={styles.layout}>
      <form className={styles.form} onSubmit={(event) => void save(event)}>
        {business}
        <fieldset>
          <legend>Logo</legend>
          <div className={styles.choices}>
            <input
              ref={file}
              type="file"
              hidden
              aria-label="Fichier du logo"
              accept="image/png,image/jpeg,image/webp"
              onChange={(event) => void chooseLogo(event.target.files?.[0])}
            />
            <Button type="button" variant="secondary" onClick={() => file.current?.click()}>
              {logo ? 'Changer le logo' : 'Ajouter un logo'}
            </Button>
            {logo ? (
              <Button type="button" variant="secondary" onClick={() => setLogo(null)}>
                Retirer le logo
              </Button>
            ) : null}
          </div>
          <p>Un PNG à fond transparent rend mieux. Sans logo, ton nom est écrit à la place.</p>
        </fieldset>

        {logo ? null : (
          <fieldset>
            <legend>Style du nom</legend>
            <div className={styles.choices}>
              {walletCardFonts.map((font) => (
                <label
                  key={font}
                  className={styles.choice}
                  style={{
                    fontFamily: walletCardFontFaces[font].family,
                    fontWeight: walletCardFontFaces[font].weight,
                  }}
                >
                  <input
                    type="radio"
                    name="police"
                    checked={design.font === font}
                    onChange={() => change({ font })}
                  />
                  {fontLabels[font]}
                </label>
              ))}
            </div>
          </fieldset>
        )}

        <fieldset>
          <legend>Couleurs</legend>
          <div className={styles.choices}>
            {themes.map(({ name, ...palette }) => (
              <label
                key={name}
                title={name}
                className={`${styles.choice} ${styles.theme}`}
                style={{
                  background: `linear-gradient(135deg, ${palette.cardColor} 50%, ${palette.stampColor} 50%)`,
                }}
              >
                <input
                  type="radio"
                  name="theme"
                  aria-label={`Thème ${name}`}
                  checked={
                    design.cardColor.toUpperCase() === palette.cardColor &&
                    design.stampColor.toUpperCase() === palette.stampColor
                  }
                  onChange={() => change(palette)}
                />
              </label>
            ))}
          </div>
          <div className={styles.choices}>
            <label className={styles.color}>
              <input
                type="color"
                style={colorField}
                value={design.cardColor.toLowerCase()}
                onChange={(event) => change({ cardColor: event.target.value.toUpperCase() })}
              />
              Carte
            </label>
            <label className={styles.color}>
              <input
                type="color"
                style={colorField}
                value={design.stampColor.toLowerCase()}
                onChange={(event) => change({ stampColor: event.target.value.toUpperCase() })}
              />
              Tampons
            </label>
          </div>
          {visibleStampColor(design).toUpperCase() === design.stampColor.toUpperCase() ? null : (
            <p>
              Ces deux couleurs sont trop proches : les tampons sont dessinés dans une teinte plus
              lisible.
            </p>
          )}
        </fieldset>

        <fieldset>
          <legend>Motif du bandeau</legend>
          <div className={styles.choices}>
            {walletCardPatterns.map((pattern) => (
              <label key={pattern} className={styles.choice}>
                <input
                  type="radio"
                  name="motif"
                  checked={design.pattern === pattern}
                  onChange={() => change({ pattern })}
                />
                {patternLabels[pattern]}
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend>Dessin du tampon</legend>
          <div className={styles.choices}>
            {walletCardStampIcons.map((stampIcon) => (
              <label
                key={stampIcon}
                title={iconLabels[stampIcon]}
                className={`${styles.choice} ${styles.icon}`}
              >
                <input
                  type="radio"
                  name="tampon"
                  aria-label={iconLabels[stampIcon]}
                  checked={design.stampIcon === stampIcon}
                  onChange={() => change({ stampIcon })}
                />
                <span
                  aria-hidden="true"
                  dangerouslySetInnerHTML={{ __html: walletCardIconSvg(stampIcon) }}
                />
              </label>
            ))}
          </div>
        </fieldset>

        <div className={styles.choices}>
          <Button type="submit" disabled={pending || !dirty}>
            {pending ? 'Enregistrement…' : 'Enregistrer ma carte'}
          </Button>
          {dirty && saved.version > 0 ? (
            <Button
              type="button"
              variant="secondary"
              disabled={pending}
              onClick={() => {
                setMessage(null);
                show(saved);
              }}
            >
              Annuler
            </Button>
          ) : null}
        </div>
        {feedback}

        <fieldset>
          <legend>Essayer l’aperçu</legend>
          <div className={styles.choices}>
            {(['VISITS', 'POINTS'] as const).map((mode) => (
              <label key={mode} className={styles.choice}>
                <input
                  type="radio"
                  name="exemple"
                  checked={example.mode === mode}
                  onChange={() => setExample({ ...example, mode })}
                />
                {mode === 'VISITS' ? 'Carte à tampons' : 'Carte à points'}
              </label>
            ))}
          </div>
          <label>
            Avancement du client d’exemple
            <input
              className={styles.range}
              type="range"
              min={0}
              max={10}
              value={example.filled}
              onChange={(event) => setExample({ ...example, filled: Number(event.target.value) })}
            />
          </label>
          <p>
            Ces deux réglages servent seulement à voir la carte. Apple et Google imposent la police
            des petits textes : ton style s’applique au nom.
          </p>
        </fieldset>
      </form>
      <CardPreview
        name={saved.merchantName}
        design={design}
        logoPngBase64={logo}
        example={example}
      />
    </div>
  );
}
