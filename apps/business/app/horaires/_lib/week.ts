import type { WeeklyHours } from '@fideleo/contracts';

/** Horaires d'un magasin (FID-99) : mêmes règles que l'API, dites en clair au commerçant. */
export type Weekday = keyof WeeklyHours;

export const weekdays: ReadonlyArray<{ id: Weekday; label: string }> = [
  { id: 'monday', label: 'Lundi' },
  { id: 'tuesday', label: 'Mardi' },
  { id: 'wednesday', label: 'Mercredi' },
  { id: 'thursday', label: 'Jeudi' },
  { id: 'friday', label: 'Vendredi' },
  { id: 'saturday', label: 'Samedi' },
  { id: 'sunday', label: 'Dimanche' },
];

export const maximumIntervals = 4;

/** Première erreur à corriger, ou null si la semaine peut être enregistrée. */
export function hoursProblem(hours: WeeklyHours): string | null {
  for (const { id, label } of weekdays) {
    let previousClose = '';
    for (const { opensAt, closesAt } of hours[id]) {
      if (!opensAt || !closesAt) return `${label} : indiquez l’ouverture et la fermeture.`;
      if (opensAt >= closesAt)
        return `${label} : la fermeture doit être après l’ouverture. Si vous fermez à minuit ou plus tard, mettez 23:59.`;
      if (opensAt < previousClose) return `${label} : la deuxième plage commence trop tôt.`;
      previousClose = closesAt;
    }
  }
  return null;
}

/** Recopie un jour sur toute la semaine, sauf les jours fermés. */
export function copyToOpenDays(hours: WeeklyHours, source: Weekday): WeeklyHours {
  return Object.fromEntries(
    weekdays.map(({ id }) => [
      id,
      hours[id].length === 0 ? [] : hours[source].map((interval) => ({ ...interval })),
    ]),
  ) as WeeklyHours;
}
