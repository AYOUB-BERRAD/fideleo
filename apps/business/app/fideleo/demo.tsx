'use client';

import { useState } from 'react';
import { Arrow } from './arrow';

const steps = [
  {
    label: 'Rejoindre une enseigne',
    title: 'La relation commence par votre choix.',
    description:
      'Le client choisit de rejoindre le programme du commerce. Chaque adhésion reste distincte, avec ses propres règles et préférences.',
    screenTitle: 'Votre commerce',
    screenText: 'Un programme de fidélité à découvrir',
    detail: 'Adhésion volontaire',
    symbol: 'join',
  },
  {
    label: 'Présenter son QR',
    title: 'Un geste simple en magasin.',
    description:
      'Le client présente son QR personnel. L’équipe identifie son adhésion dans cette enseigne et enregistre l’activité selon le programme.',
    screenTitle: 'Mon QR personnel',
    screenText: 'À présenter à l’équipe du magasin',
    detail: 'Identification du client',
    symbol: 'qr',
  },
  {
    label: 'Retrouver ses avantages',
    title: 'Une progression qui se comprend.',
    description:
      'Le client retrouve les points ou visites de cette enseigne, les conditions de ses récompenses et son historique. L’équipe confirme leur remise en magasin.',
    screenTitle: 'Mes avantages',
    screenText: 'Les règles de votre enseigne, en toute clarté',
    detail: 'Récompenses par enseigne',
    symbol: 'gift',
  },
] as const;

export function DemoSymbol({ kind }: { kind: 'join' | 'qr' | 'gift' }) {
  return (
    <svg viewBox="0 0 80 80" fill="none" aria-hidden="true" focusable="false">
      {kind === 'qr' ? (
        <g stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round">
          <rect x="12" y="12" width="21" height="21" rx="3" />
          <rect x="47" y="12" width="21" height="21" rx="3" />
          <rect x="12" y="47" width="21" height="21" rx="3" />
          <path d="M48 48h8v8h12M48 65h8M67 47v-1" />
        </g>
      ) : kind === 'gift' ? (
        <g stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M17 36h46v31H17zM13 27h54v12H13zM40 28v39" />
          <path d="M40 27c-28 0-21-21-10-15 5 3 10 15 10 15Zm0 0c28 0 21-21 10-15-5 3-10 15-10 15Z" />
        </g>
      ) : (
        <g stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M19 30v37h42V30M14 30l8-17h36l8 17M29 67V46h15v21" />
          <path d="M14 30c0 10 13 10 13 0 0 10 13 10 13 0 0 10 13 10 13 0 0 10 13 10 13 0" />
        </g>
      )}
    </svg>
  );
}

export function PublicDemo() {
  const [selected, setSelected] = useState(0);
  const step = steps[selected]!;
  return (
    <div className="public-demo">
      <div className="public-demo__controls">
        <p className="public-eyebrow">Démonstration guidée</p>
        <h2 id="demo-title">
          Du premier passage
          <br />à la prochaine visite.
        </h2>
        <p className="public-section-intro">
          Explorez le parcours, du côté du client et du commerce.
        </p>
        <div className="public-demo__steps" role="group" aria-label="Étapes de la démonstration">
          {steps.map((item, index) => (
            <button
              key={item.label}
              type="button"
              aria-pressed={index === selected}
              aria-controls="demo-explanation"
              onClick={() => setSelected(index)}
            >
              <span aria-hidden="true">0{index + 1}</span>
              {item.label}
              <Arrow />
            </button>
          ))}
        </div>
        <p className="public-demo__notice">
          Exemple illustratif, sans compte ni collecte de contacts. Aucun QR de cette page n’est
          utilisable en magasin.
        </p>
      </div>
      <div className="public-demo__scene">
        <div className="public-demo__screen" aria-hidden="true">
          <span className="public-wordmark">
            fideleo<span>•</span>
          </span>
          <div className="public-demo__symbol">
            <DemoSymbol kind={step.symbol} />
          </div>
          <strong>{step.screenTitle}</strong>
          <p>{step.screenText}</p>
          <span className="public-demo__detail">{step.detail}</span>
          <span className="public-demo__preview">Illustration du parcours</span>
        </div>
        <div
          id="demo-explanation"
          className="public-demo__explanation"
          aria-live="polite"
          aria-atomic="true"
        >
          <h3>{step.title}</h3>
          <p>{step.description}</p>
        </div>
      </div>
    </div>
  );
}
