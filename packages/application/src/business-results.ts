import {
  buildBusinessResults,
  resultsPeriod,
  ResultsError,
  type BusinessResults,
  type BusinessResultsReader,
} from '@fideleo/domain';

/** Tableau de bord des résultats (FID-87, ADR-019 proposé). Lecture seule, aucune écriture. */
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
    const found = await this.dependencies.reader.timezone(command.tenantId, command.storeId);
    if (command.storeId !== null && found === null)
      throw new ResultsError('RESULTS_STORE_NOT_FOUND', 'Store was not found in this tenant.');
    const timezone = found ?? defaultResultsTimezone;
    const asOf = this.dependencies.now();
    if (Number.isNaN(asOf.getTime()))
      throw new ResultsError('RESULTS_PERIOD_INVALID', 'Clock is invalid.');
    const period = resultsPeriod(command.from, command.to, localDay(asOf, timezone));
    const counts = await this.dependencies.reader.counts({
      tenantId: command.tenantId,
      storeId: command.storeId,
      period,
      timezone,
    });
    return buildBusinessResults({ period, timezone, counts, asOf });
  }
}
