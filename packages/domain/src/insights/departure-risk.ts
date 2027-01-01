/**
 * Risque de départ d'un client, heuristique H1 (FID-60, ADR-010).
 *
 * Repère calculé à partir de passages mesurés, avec ses facteurs : ni probabilité, ni prédiction.
 * Sans assez d'historique, le niveau est UNKNOWN et aucun score n'est donné.
 */
export const departureRiskVersion = 'H1';
export const departureRiskMinimumAgeDays = 60;
export const departureRiskMinimumVisits = 3;

export type DepartureRiskLevel = 'UNKNOWN' | 'LOW' | 'MEDIUM' | 'HIGH';

/** Passages nets (acceptés, pas entièrement annulés) mesurés à `asOf`. */
export interface DepartureRiskFacts {
  memberSince: Date;
  totalVisits: number;
  lastVisitAt: Date | null;
  visitsLast30Days: number;
  visitsPrevious30Days: number;
}

export interface DepartureRisk {
  version: typeof departureRiskVersion;
  level: DepartureRiskLevel;
  score: number | null;
  factors: {
    memberDays: number;
    totalVisits: number;
    daysSinceLastVisit: number | null;
    visitsLast30Days: number;
    visitsPrevious30Days: number;
  };
}

const day = 86_400_000;

function elapsedDays(from: Date, to: Date): number {
  const days = Math.floor((to.getTime() - from.getTime()) / day);
  if (!Number.isFinite(days)) throw new RangeError('Departure risk dates are invalid.');
  return Math.max(0, days);
}

export function departureRisk(facts: DepartureRiskFacts, asOf: Date): DepartureRisk {
  for (const value of [facts.totalVisits, facts.visitsLast30Days, facts.visitsPrevious30Days])
    if (!Number.isSafeInteger(value) || value < 0)
      throw new RangeError('Departure risk counts must be natural numbers.');
  const factors = {
    memberDays: elapsedDays(facts.memberSince, asOf),
    totalVisits: facts.totalVisits,
    daysSinceLastVisit: facts.lastVisitAt ? elapsedDays(facts.lastVisitAt, asOf) : null,
    visitsLast30Days: facts.visitsLast30Days,
    visitsPrevious30Days: facts.visitsPrevious30Days,
  };
  if (
    factors.memberDays < departureRiskMinimumAgeDays ||
    factors.totalVisits < departureRiskMinimumVisits ||
    factors.daysSinceLastVisit === null
  )
    return { version: departureRiskVersion, level: 'UNKNOWN', score: null, factors };
  const recency = Math.min(factors.daysSinceLastVisit / 60, 1);
  const decline = Math.max(
    0,
    1 - factors.visitsLast30Days / Math.max(factors.visitsPrevious30Days, 1),
  );
  const score = Math.round(70 * recency + 30 * decline);
  return {
    version: departureRiskVersion,
    level: score >= 70 ? 'HIGH' : score >= 40 ? 'MEDIUM' : 'LOW',
    score,
    factors,
  };
}
