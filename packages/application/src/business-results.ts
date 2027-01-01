import {
  buildBusinessResults,
  matureCohort,
  measuredRate,
  resultsPeriod,
  ResultsError,
  returnWindowDays,
  type BusinessAnalytics,
  type BusinessResults,
  type BusinessResultsReader,
} from '@fideleo/domain';

/** Tableau de bord des résultats (FID-87, ADR-019). Lecture seule, aucune écriture. */
export interface GetBusinessResultsCommand {
  tenantId: string;
  storeId: string | null;
  from: string;
  to: string;
}

export const defaultResultsTimezone = 'Africa/Casablanca';

function localDay(at: Date, timezone: string): string {
  // en-CA formate en AAAA-MM-JJ.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
}

export class GetBusinessResults {
  constructor(private readonly dependencies: { reader: BusinessResultsReader; now: () => Date }) {}

  async execute(command: GetBusinessResultsCommand): Promise<BusinessResults> {
    const { asOf, period, timezone } = await this.period(command);
    const counts = await this.dependencies.reader.counts({
      tenantId: command.tenantId,
      storeId: command.storeId,
      period,
      timezone,
    });
    return buildBusinessResults({ period, timezone, counts, asOf });
  }

  /** Retour à 30 jours et comparaison des magasins autorisés (FID-61, ADR-019 §6). */
  async analytics(
    command: GetBusinessResultsCommand & { storeIds: readonly string[] | null },
  ): Promise<BusinessAnalytics> {
    const { asOf, period, timezone, today } = await this.period(command);
    const cohort = matureCohort(period, today);
    const { tenantId, storeId, storeIds } = command;
    const [{ members, returned }, stores] = await Promise.all([
      this.dependencies.reader.returnCohort({ tenantId, storeId, period: cohort, timezone }),
      this.dependencies.reader.storeCounts({ tenantId, storeIds, period }),
    ]);
    return {
      period,
      returnCohort: {
        from: cohort.from,
        to: cohort.to,
        windowDays: returnWindowDays,
        members,
        returned,
        rate: measuredRate(returned, members),
      },
      stores: stores.map((store) => ({
        ...store,
        returnRate: measuredRate(store.returningMembers, store.activeMembers),
      })),
      asOf,
    };
  }

  private async period(command: GetBusinessResultsCommand) {
    const found = await this.dependencies.reader.timezone(command.tenantId, command.storeId);
    if (command.storeId !== null && found === null)
      throw new ResultsError('RESULTS_STORE_NOT_FOUND', 'Store was not found in this tenant.');
    const timezone = found ?? defaultResultsTimezone;
    const asOf = this.dependencies.now();
    if (Number.isNaN(asOf.getTime()))
      throw new ResultsError('RESULTS_PERIOD_INVALID', 'Clock is invalid.');
    const today = localDay(asOf, timezone);
    return { asOf, timezone, today, period: resultsPeriod(command.from, command.to, today) };
  }
}
