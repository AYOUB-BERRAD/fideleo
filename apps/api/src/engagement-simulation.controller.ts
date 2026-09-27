import {
  SimulateEngagementDraft,
  type EngagementSimulationCommand,
  type EngagementSimulationResult,
} from '@fideleo/application';
import { parseApiEnvironment } from '@fideleo/config';
import {
  parseEngagementSimulationRequest,
  type EngagementSimulationResponse,
} from '@fideleo/contracts';
import { PostgresEngagementSimulationSource } from '@fideleo/database';
import { EngagementSimulationError, ProgramError, StaffAccessError } from '@fideleo/domain';
import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Inject,
  Injectable,
  type OnModuleDestroy,
  Param,
  Post,
  Res,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { Pool } from 'pg';
import { AuthenticationError, CurrentIdentity, type AuthenticatedIdentity } from './authentication';
import { asValidationErrors, isUuid, problem, requestId } from './problem';
import { mapAccessError, StaffAuthorization } from './staff-authorization';

export interface EngagementSimulationOperations {
  simulate(command: EngagementSimulationCommand): Promise<EngagementSimulationResult>;
}

@Injectable()
export class EngagementSimulationDependencies
  implements EngagementSimulationOperations, OnModuleDestroy
{
  private readonly pool = new Pool({
    connectionString: parseApiEnvironment(process.env).DATABASE_URL,
  });
  private readonly operation = new SimulateEngagementDraft(
    new PostgresEngagementSimulationSource(this.pool),
  );

  simulate(command: EngagementSimulationCommand) {
    return this.operation.execute(command);
  }

  async onModuleDestroy() {
    await this.pool.end();
  }
}

function tierResponse(item: NonNullable<EngagementSimulationResult['tier']>['current']) {
  if (!item) return null;
  return {
    id: item.id,
    programVersionId: item.programVersionId,
    rank: item.rank,
    name: item.name,
    threshold: item.threshold.toString(),
    windowDays: item.windowDays,
    benefits: [...item.benefits],
  };
}

function response(result: EngagementSimulationResult): EngagementSimulationResponse {
  return {
    programVersionId: result.programVersionId,
    assumptions: [...result.assumptions],
    tier: result.tier
      ? {
          qualifyingUnits: result.tier.qualifyingUnits.toString(),
          current: tierResponse(result.tier.current),
          next: tierResponse(result.tier.next),
          unitsToNext: result.tier.unitsToNext?.toString() ?? null,
          assumptions: [...result.tier.assumptions],
          explanations: [...result.tier.explanations],
        }
      : null,
    challenge: result.challenge
      ? {
          challengeDefinitionId: result.challenge.challengeDefinitionId,
          state: result.challenge.state,
          metric: result.challenge.metric,
          hypotheticalQuantity: result.challenge.hypotheticalQuantity.toString(),
          progress: result.challenge.progress.toString(),
          completed: result.challenge.completed,
          wouldGrantBonus: result.challenge.wouldGrantBonus,
          assumptions: [...result.challenge.assumptions],
          explanations: [...result.challenge.explanations],
        }
      : null,
    streak: result.streak
      ? {
          streakRuleId: result.streak.streakRuleId,
          period: result.streak.period,
          consecutiveSuccesses: result.streak.consecutiveSuccesses,
          longestStreak: result.streak.longestStreak,
          targetReached: result.streak.targetReached,
          targetReachedOn: result.streak.targetReachedOn,
          lastBreakPeriodStartLocal: result.streak.lastBreakPeriodStartLocal,
          wouldGrantBonus: result.streak.wouldGrantBonus,
          assumptions: [...result.streak.assumptions],
          explanations: [...result.streak.explanations],
        }
      : null,
  };
}

function mapSimulationError(error: unknown, currentRequestId: string): never {
  if (error instanceof EngagementSimulationError) {
    throw problem(
      error.code === 'ENGAGEMENT_SIMULATION_NOT_DRAFT' ? 409 : 422,
      error.code,
      'Engagement simulation rejected',
      error.message,
      currentRequestId,
    );
  }
  if (error instanceof ProgramError) {
    const status =
      error.code === 'PROGRAM_NOT_FOUND' || error.code === 'PROGRAM_VERSION_NOT_FOUND' ? 404 : 422;
    throw problem(
      status,
      error.code,
      'Program resource unavailable',
      error.message,
      currentRequestId,
    );
  }
  throw error;
}

@Controller('business/programs/:programId/versions/:versionId/engagement-simulation')
export class EngagementSimulationController {
  constructor(
    @Inject(EngagementSimulationDependencies)
    private readonly simulations: EngagementSimulationOperations,
    @Inject(StaffAuthorization) private readonly authorization: StaffAuthorization,
  ) {}

  @Post()
  @HttpCode(200)
  async simulate(
    @Headers('x-tenant-id') tenantHeader: string | undefined,
    @Param('programId') programId: string,
    @Param('versionId') versionId: string,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<EngagementSimulationResponse> {
    const currentRequestId = requestId(requestIdHeader);
    if (!tenantHeader || !isUuid(tenantHeader) || !isUuid(programId) || !isUuid(versionId)) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'Engagement simulation scope is invalid.',
        currentRequestId,
      );
    }
    let payload;
    try {
      payload = parseEngagementSimulationRequest(body);
    } catch (error) {
      throw problem(
        422,
        'ENGAGEMENT_SIMULATION_INVALID',
        'Engagement simulation is invalid',
        'Hypotheses must be bounded and refer to definitions in the selected DRAFT.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    try {
      await this.authorization.authorize(identity, tenantHeader, 'programs.publish', {
        sensitive: false,
      });
      const result = await this.simulations.simulate({
        tenantId: tenantHeader,
        programId,
        versionId,
        tier: payload.tier ? { qualifyingUnits: BigInt(payload.tier.qualifyingUnits) } : undefined,
        challenge: payload.challenge
          ? {
              challengeDefinitionId: payload.challenge.challengeDefinitionId,
              occurredAt: new Date(payload.challenge.occurredAt),
              activityCount: BigInt(payload.challenge.activityCount),
              earnedUnits: BigInt(payload.challenge.earnedUnits),
            }
          : undefined,
        streak: payload.streak
          ? {
              streakRuleId: payload.streak.streakRuleId,
              periods: payload.streak.periods,
            }
          : undefined,
      });
      reply.header('ETag', `"draft-${result.draftUpdatedAt.getTime()}"`);
      return response(result);
    } catch (error) {
      if (error instanceof StaffAccessError || error instanceof AuthenticationError) {
        return mapAccessError(error, currentRequestId);
      }
      return mapSimulationError(error, currentRequestId);
    }
  }
}
