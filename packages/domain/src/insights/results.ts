/**
 * Tableau de bord des résultats du commerçant (FID-87, ADR-019).
 *
 * Domaine pur : période, définitions et calcul des taux à partir de comptes mesurés en base.
 * Aucun gain estimé en dirhams : seuls des faits enregistrés (passages, remises) sont affichés.
 */

export const maximumResultsPeriodDays = 92;

export type ResultsErrorCode = 'RESULTS_PERIOD_INVALID' | 'RESULTS_STORE_NOT_FOUND';

export class ResultsError extends Error {
  constructor(
    readonly code: ResultsErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ResultsError';
  }
}

const localDatePattern = /^(\d{4})-(\d{2})-(\d{2})$/u;

function invalid(message: string): never {
  throw new ResultsError('RESULTS_PERIOD_INVALID', message);
}

/** Jour local au format AAAA-MM-JJ, converti en nombre de jours depuis l'époque (UTC). */
function epochDay(value: string, field: string): number {
  const match = localDatePattern.exec(value);
  if (!match) return invalid(`${field} must be a YYYY-MM-DD date.`);
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const time = Date.UTC(year, month - 1, day);
  const date = new Date(time);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  )
    return invalid(`${field} is not a calendar date.`);
  return time / 86_400_000;
}

function isoDay(epoch: number): string {
  return new Date(epoch * 86_400_000).toISOString().slice(0, 10);
}

export interface ResultsPeriod {
  /** Premier jour inclus, dans le fuseau du magasin ou du commerce. */
  from: string;
  /** Dernier jour inclus. */
  to: string;
  days: number;
}

/** Période de 1 à 92 jours, bornes incluses, qui ne commence pas après `today` (jour local). */
export function resultsPeriod(from: string, to: string, today: string): ResultsPeriod {
  const start = epochDay(from, 'from');
  const end = epochDay(to, 'to');
  const current = epochDay(today, 'today');
  if (end < start) invalid('from must not be after to.');
  if (start > current) invalid('The period must not start in the future.');
  const days = end - start + 1;
  if (days > maximumResultsPeriodDays)
    invalid(`The period must not exceed ${maximumResultsPeriodDays} days.`);
  return { from, to, days };
}

/** Jours de la période, dans l'ordre, pour une série sans trou. */
export function periodDays(period: ResultsPeriod): string[] {
  const start = epochDay(period.from, 'from');
  return Array.from({ length: period.days }, (_, index) => isoDay(start + index));
}

/** Comptes mesurés en base pour une période (aucune estimation). */
export interface ResultsCounts {
  visits: number;
  activeMembers: number;
  returningMembers: number;
  newMembers: number;
  rewardsFulfilled: number;
  daily: ReadonlyArray<{ day: string; visits: number; activeMembers: number }>;
}

export interface BusinessResults extends ResultsCounts {
  period: ResultsPeriod;
  timezone: string;
  /** Part des clients actifs venus au moins deux jours différents ; null sans client actif. */
  returnRate: number | null;
  daily: Array<{ day: string; visits: number; activeMembers: number }>;
  asOf: Date;
}

function count(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value < 0) invalid(`${field} must be a natural number.`);
  return value;
}

/** Assemble le tableau de bord : contrôle des comptes, série complète, taux arrondi à 0,1 %. */
export function buildBusinessResults(input: {
  period: ResultsPeriod;
  timezone: string;
  counts: ResultsCounts;
  asOf: Date;
}): BusinessResults {
  const { counts } = input;
  const activeMembers = count(counts.activeMembers, 'activeMembers');
  const returningMembers = count(counts.returningMembers, 'returningMembers');
  if (returningMembers > activeMembers) invalid('returningMembers cannot exceed activeMembers.');
  const newMembers = count(counts.newMembers, 'newMembers');
  if (newMembers > activeMembers) invalid('newMembers cannot exceed activeMembers.');
  const byDay = new Map(counts.daily.map((entry) => [entry.day, entry]));
  const daily = periodDays(input.period).map((day) => {
    const entry = byDay.get(day);
    return {
      day,
      visits: count(entry?.visits ?? 0, 'daily.visits'),
      activeMembers: count(entry?.activeMembers ?? 0, 'daily.activeMembers'),
    };
  });
  if (byDay.size > 0 && [...byDay.keys()].some((day) => !daily.some((d) => d.day === day)))
    invalid('daily contains a day outside the period.');
  return {
    period: input.period,
    timezone: input.timezone,
    visits: count(counts.visits, 'visits'),
    activeMembers,
    returningMembers,
    newMembers,
    rewardsFulfilled: count(counts.rewardsFulfilled, 'rewardsFulfilled'),
    returnRate: measuredRate(returningMembers, activeMembers),
    daily,
    asOf: new Date(input.asOf),
  };
}

/** Fenêtre de retour (US-046) : un client revient s'il repasse dans les 30 jours suivants. */
export const returnWindowDays = 30;

/**
 * Cohorte mûre : les premiers passages dont les 30 jours d'observation sont entièrement écoulés.
 * Elle a la durée de la période choisie et se termine au plus tard 31 jours avant aujourd'hui, pour
 * qu'un client arrivé hier ne compte jamais comme perdu.
 */
export function matureCohort(period: ResultsPeriod, today: string): ResultsPeriod {
  const last = Math.min(epochDay(period.to, 'to'), epochDay(today, 'today') - returnWindowDays - 1);
  return { from: isoDay(last - period.days + 1), to: isoDay(last), days: period.days };
}

/** Taux arrondi à 0,1 %, absent sans dénominateur. */
export function measuredRate(part: number, total: number): number | null {
  if (count(part, 'part') > count(total, 'total')) invalid('part cannot exceed total.');
  return total === 0 ? null : Math.round((part / total) * 1000) / 1000;
}

export interface StoreResultsCounts {
  storeId: string;
  name: string;
  visits: number;
  activeMembers: number;
  returningMembers: number;
  newMembers: number;
  rewardsFulfilled: number;
}

export interface BusinessAnalytics {
  period: ResultsPeriod;
  returnCohort: {
    from: string;
    to: string;
    windowDays: number;
    members: number;
    returned: number;
    rate: number | null;
  };
  /** Un client venu dans deux magasins compte dans chacun : ces lignes ne s'additionnent pas. */
  stores: Array<StoreResultsCounts & { returnRate: number | null }>;
  asOf: Date;
}

export interface BusinessResultsQuery {
  tenantId: string;
  /** null : tous les magasins du commerce (réservé aux accès « tous magasins »). */
  storeId: string | null;
  period: ResultsPeriod;
}

export interface BusinessResultsReader {
  /**
   * Fuseau des jours : celui du magasin demandé (null s'il n'existe pas dans ce commerce), sinon
   * celui du plus ancien magasin actif du commerce (null s'il n'y en a aucun).
   */
  timezone(tenantId: string, storeId: string | null): Promise<string | null>;
  counts(query: BusinessResultsQuery & { timezone: string }): Promise<ResultsCounts>;
  /** Clients de la cohorte, et ceux revenus un autre jour dans la fenêtre. */
  returnCohort(
    query: BusinessResultsQuery & { timezone: string },
  ): Promise<{ members: number; returned: number }>;
  /** Un compte par magasin autorisé (`storeIds` null : tous), jours dans le fuseau du magasin. */
  storeCounts(query: {
    tenantId: string;
    storeIds: readonly string[] | null;
    period: ResultsPeriod;
  }): Promise<StoreResultsCounts[]>;
}
