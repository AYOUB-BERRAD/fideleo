import type { BusinessAnalyticsView, BusinessResultsView } from './results-panel';

/**
 * Export des résultats affichés (FID-61) : des comptes, jamais un client. Le tableur français
 * attend « ; » et la virgule décimale ; l'indicateur d'ordre des octets garde les accents.
 */
function cell(value: string | number): string {
  if (typeof value === 'number') return String(value).replace('.', ',');
  // Un nom de magasin commençant par =, +, - ou @ serait lu comme une formule.
  const safe = /^[=+\-@\t\r]/u.test(value) ? `'${value}` : value;
  return /[";\r\n]/u.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

const percent = (rate: number | null) => (rate === null ? '' : Math.round(rate * 1000) / 10);

export function resultsCsv(
  results: BusinessResultsView,
  analytics: BusinessAnalyticsView | null,
  scopeName: string,
): string {
  const rows: Array<Array<string | number>> = [
    ['Magasin', scopeName],
    ['Période', results.from, results.to],
    ['Calculé le', results.asOf],
    [],
    ['Indicateur', 'Valeur'],
    ['Passages', results.visits],
    ['Clients actifs', results.activeMembers],
    ['Clients revenus un autre jour', results.returningMembers],
    ['Taux de retour (%)', percent(results.returnRate)],
    ['Nouveaux clients', results.newMembers],
    ['Récompenses remises', results.rewardsFulfilled],
  ];
  if (analytics) {
    const { returnCohort: cohort, stores } = analytics;
    rows.push(
      [],
      [`Retour à ${cohort.windowDays} jours`, 'Valeur'],
      ['Premiers passages du', cohort.from, cohort.to],
      ['Nouveaux clients observés', cohort.members],
      ['Revenus', cohort.returned],
      ['Taux (%)', percent(cohort.rate)],
      [],
      [
        'Magasin',
        'Passages',
        'Clients actifs',
        'Clients revenus',
        'Taux de retour (%)',
        'Nouveaux clients',
        'Récompenses remises',
      ],
      ...stores.map((store) => [
        store.name,
        store.visits,
        store.activeMembers,
        store.returningMembers,
        percent(store.returnRate),
        store.newMembers,
        store.rewardsFulfilled,
      ]),
    );
  }
  rows.push(
    [],
    ['Jour', 'Passages', 'Clients'],
    ...results.daily.map((entry) => [entry.day, entry.visits, entry.activeMembers]),
  );
  return `\uFEFF${rows.map((row) => row.map(cell).join(';')).join('\r\n')}\r\n`;
}
