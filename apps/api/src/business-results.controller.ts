import { GetBusinessResults, type GetBusinessResultsCommand } from '@fideleo/application';
import { parseApiEnvironment } from '@fideleo/config';
import {
  parseBusinessResultsQuery,
  type BusinessAnalyticsResponse,
  type BusinessResultsResponse,
} from '@fideleo/contracts';
import { PostgresBusinessResultsReader } from '@fideleo/database';
import { ResultsError, StaffAccessError } from '@fideleo/domain';
import {
  Controller,
  Get,
  Header,
  Headers,
  Inject,
  Injectable,
  type OnModuleDestroy,
  Param,
  Query,
} from '@nestjs/common';
import type { Pool } from 'pg';
import { apiPool } from './database-pool';
import {
  AuthenticationError,
  CurrentIdentity,
  RequireSessionAudience,
  type AuthenticatedIdentity,
} from './authentication';
import { asValidationErrors, isUuid, problem, requestId } from './problem';
import { mapAccessError, StaffAuthorization } from './staff-authorization';

/** Tableau de bord des résultats (FID-87, ADR-019). Lecture seule et agrégée. */
@Injectable()
export class BusinessResultsDependencies implements OnModuleDestroy {
  private readonly pool: Pool;
  readonly getResults: GetBusinessResults;

  constructor() {
    const environment = parseApiEnvironment(process.env);
    this.pool = apiPool(environment);
    this.getResults = new GetBusinessResults({
      reader: new PostgresBusinessResultsReader(this.pool),
      now: () => new Date(),
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}

@Controller('tenants/:tenantId/results')
@RequireSessionAudience('staff')
export class BusinessResultsController {
  constructor(
    @Inject(BusinessResultsDependencies) private readonly dependencies: BusinessResultsDependencies,
    @Inject(StaffAuthorization) private readonly authorization: StaffAuthorization,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  get(
    @Param('tenantId') tenantId: string,
    @Query() query: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<BusinessResultsResponse> {
    return this.run(tenantId, query, identity, requestIdHeader, async (command) => {
      const results = await this.dependencies.getResults.execute(command);
      return {
        tenantId,
        storeId: command.storeId,
        from: results.period.from,
        to: results.period.to,
        timezone: results.timezone,
        visits: results.visits,
        activeMembers: results.activeMembers,
        returningMembers: results.returningMembers,
        returnRate: results.returnRate,
        newMembers: results.newMembers,
        rewardsFulfilled: results.rewardsFulfilled,
        daily: results.daily,
        asOf: results.asOf.toISOString(),
      };
    });
  }

  /** Retour à 30 jours et comparaison des magasins que ce compte peut lire (FID-61). */
  @Get('analytics')
  @Header('Cache-Control', 'no-store')
  analytics(
    @Param('tenantId') tenantId: string,
    @Query() query: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<BusinessAnalyticsResponse> {
    return this.run(tenantId, query, identity, requestIdHeader, async (command, storeIds) => {
      const analytics = await this.dependencies.getResults.analytics({ ...command, storeIds });
      return {
        tenantId,
        storeId: command.storeId,
        from: analytics.period.from,
        to: analytics.period.to,
        returnCohort: analytics.returnCohort,
        stores: analytics.stores,
        asOf: analytics.asOf.toISOString(),
      };
    });
  }

  private async run<T>(
    tenantId: string,
    query: unknown,
    identity: AuthenticatedIdentity,
    requestIdHeader: string | undefined,
    read: (command: GetBusinessResultsCommand, storeIds: readonly string[] | null) => Promise<T>,
  ): Promise<T> {
    const currentRequestId = requestId(requestIdHeader);
    let parsed;
    try {
      if (!isUuid(tenantId)) throw new Error('tenantId must be a UUID.');
      parsed = parseBusinessResultsQuery(query);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'The results query is invalid.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    const storeId = parsed.storeId ?? null;
    try {
      // Sans magasin : réservé aux accès « tous magasins » (assertStaffAuthorized l'impose).
      const { access } = await this.authorization.authorize(identity, tenantId, 'results.read', {
        ...(storeId ? { storeId } : {}),
      });
      return await read(
        { tenantId, storeId, from: parsed.from, to: parsed.to },
        access.membership.allStores ? null : access.storeIds,
      );
    } catch (error) {
      if (error instanceof StaffAccessError || error instanceof AuthenticationError)
        return mapAccessError(error, currentRequestId);
      if (error instanceof ResultsError)
        throw problem(
          error.code === 'RESULTS_STORE_NOT_FOUND' ? 404 : 422,
          error.code,
          error.code === 'RESULTS_STORE_NOT_FOUND' ? 'Store not found' : 'Invalid period',
          error.message,
          currentRequestId,
        );
      throw error;
    }
  }
}
