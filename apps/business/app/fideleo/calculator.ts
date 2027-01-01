/** Calculateur public (FID-108) : une multiplication des chiffres du visiteur, jamais une promesse. */
export interface CalculatorInput {
  customersPerDay: number;
  basketMad: number;
  openDays: number;
  /** Hypothèse du visiteur : clients en plus, en pourcentage. */
  extraPercent: number;
}

export const calculatorFields = [
  { key: 'customersPerDay', label: 'Clients par jour', min: 5, max: 300, step: 5, unit: '' },
  { key: 'basketMad', label: 'Panier moyen', min: 5, max: 500, step: 5, unit: ' DH' },
  { key: 'openDays', label: 'Jours ouverts par mois', min: 10, max: 31, step: 1, unit: '' },
  {
    key: 'extraPercent',
    label: 'Visites en plus (ton hypothèse)',
    min: 1,
    max: 30,
    step: 1,
    unit: ' %',
  },
] as const;

export const calculatorStart: CalculatorInput = {
  customersPerDay: 50,
  basketMad: 40,
  openDays: 26,
  extraPercent: 5,
};

export function extraVisits(input: CalculatorInput): number {
  return Math.round((input.customersPerDay * input.openDays * input.extraPercent) / 100);
}

/** Chiffre d'affaires en plus par mois : pas un bénéfice, et aucun coût n'est déduit. */
export function extraRevenueMad(input: CalculatorInput): number {
  return extraVisits(input) * input.basketMad;
}
