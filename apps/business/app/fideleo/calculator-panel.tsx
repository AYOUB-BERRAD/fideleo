'use client';

import { useState } from 'react';
import { calculatorFields, calculatorStart, extraRevenueMad, extraVisits } from './calculator';

const number = new Intl.NumberFormat('fr-FR');

export function CalculatorPanel() {
  const [input, setInput] = useState(calculatorStart);
  return (
    <div className="site-grid site-grid--two">
      <div className="site-panel">
        {calculatorFields.map((field) => (
          <label key={field.key} className="site-range">
            <span>
              {field.label}
              <b>
                {number.format(input[field.key])}
                {field.unit}
              </b>
            </span>
            <input
              type="range"
              min={field.min}
              max={field.max}
              step={field.step}
              value={input[field.key]}
              onChange={(event) => setInput({ ...input, [field.key]: event.target.valueAsNumber })}
            />
          </label>
        ))}
      </div>
      <div className="site-panel site-panel--dark" aria-live="polite" aria-atomic="true">
        <p className="site-hand">Avec tes chiffres</p>
        <p className="site-result__line">
          <span>Visites en plus</span>
          <b>{number.format(extraVisits(input))} / mois</b>
        </p>
        <p className="site-result__label">Ventes en plus par mois</p>
        <p className="site-result__value">+ {number.format(extraRevenueMad(input))} DH</p>
        <p className="site-note">
          C’est un calcul sur ton hypothèse, pas une promesse. Il s’agit de ventes, pas de bénéfice
          : tes coûts et l’abonnement ne sont pas déduits.
        </p>
      </div>
    </div>
  );
}
