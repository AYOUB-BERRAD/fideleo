'use client';

import { useState } from 'react';
import { calculatorFields, calculatorStart, extraRevenueMad, extraVisits } from './calculator';

const number = new Intl.NumberFormat('fr-FR');

export function CalculatorPanel() {
  const [input, setInput] = useState(calculatorStart);
  const revenue = extraRevenueMad(input);
  return (
    <div className="home-calc">
      <div className="home-calc__fields">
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
      <div aria-live="polite" aria-atomic="true">
        <p className="site-hand">Ventes en plus par mois, avec tes chiffres</p>
        <p className="home-calc__value" data-long={revenue >= 100_000}>
          + {number.format(revenue)} <small>DH</small>
        </p>
        <p className="site-note">
          Soit {number.format(extraVisits(input))} visites en plus. C’est un calcul sur ton
          hypothèse, pas une promesse. Il s’agit de ventes, pas de bénéfice : tes coûts et
          l’abonnement ne sont pas déduits.
        </p>
      </div>
    </div>
  );
}
