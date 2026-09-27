import {
  EngagementSimulationError,
  simulateChallenge,
  simulateStreak,
  simulateTier,
  type ChallengeDefinition,
  type ChallengeSimulation,
  type ProgramVersionSnapshot,
  type StreakRuleDefinition,
  type StreakSimulation,
  type StreakSimulationPeriod,
  type TierDefinition,
  type TierSimulation,
} from '@fideleo/domain';

export interface EngagementSimulationSource {
  withDraft<T>(
    input: {
      tenantId: string;
      programId: string;
      versionId: string;
      includeTiers: boolean;
      includeChallenges: boolean;
      includeStreaks: boolean;
    },
    operation: (draft: EngagementSimulationDraft) => Promise<T> | T,
  ): Promise<T>;
}

export interface EngagementSimulationDraft {
  snapshot: ProgramVersionSnapshot;
  tiers: readonly TierDefinition[];
  challenges: readonly ChallengeDefinition[];
  streaks: readonly StreakRuleDefinition[];
}

export interface EngagementSimulationCommand {
  tenantId: string;
  programId: string;
  versionId: string;
  tier?: { qualifyingUnits: bigint };
  challenge?: {
    challengeDefinitionId: string;
    occurredAt: Date;
    activityCount: bigint;
    earnedUnits: bigint;
  };
  streak?: {
    streakRuleId: string;
    periods: readonly StreakSimulationPeriod[];
  };
}

export interface EngagementSimulationResult {
  programVersionId: string;
  draftUpdatedAt: Date;
  tier: TierSimulation | null;
  challenge: ChallengeSimulation | null;
  streak: StreakSimulation | null;
  assumptions: readonly string[];
}

export class SimulateEngagementDraft {
  constructor(private readonly source: EngagementSimulationSource) {}

  async execute(command: EngagementSimulationCommand): Promise<EngagementSimulationResult> {
    return this.source.withDraft(
      {
        tenantId: command.tenantId,
        programId: command.programId,
        versionId: command.versionId,
        includeTiers: command.tier !== undefined,
        includeChallenges: command.challenge !== undefined,
        includeStreaks: command.streak !== undefined,
      },
      ({ snapshot, tiers, challenges, streaks }) => {
        if (snapshot.version.status !== 'DRAFT') {
          throw new EngagementSimulationError(
            'ENGAGEMENT_SIMULATION_NOT_DRAFT',
            'Only a DRAFT ProgramVersion can be simulated.',
          );
        }

        const challengeDefinition = command.challenge
          ? challenges.find((item) => item.id === command.challenge?.challengeDefinitionId)
          : undefined;
        if (command.challenge && !challengeDefinition) {
          throw new EngagementSimulationError(
            'ENGAGEMENT_SIMULATION_INVALID',
            'The selected ChallengeDefinition does not belong to this ProgramVersion.',
          );
        }
        const streakRule = command.streak
          ? streaks.find((item) => item.id === command.streak?.streakRuleId)
          : undefined;
        if (command.streak && !streakRule) {
          throw new EngagementSimulationError(
            'ENGAGEMENT_SIMULATION_INVALID',
            'The selected StreakRuleDefinition does not belong to this ProgramVersion.',
          );
        }

        return {
          programVersionId: snapshot.version.id,
          draftUpdatedAt: snapshot.version.updatedAt,
          tier: command.tier ? simulateTier(tiers, command.tier.qualifyingUnits) : null,
          challenge:
            command.challenge && challengeDefinition
              ? simulateChallenge(challengeDefinition, command.challenge)
              : null,
          streak:
            command.streak && streakRule
              ? simulateStreak(streakRule, command.streak.periods)
              : null,
          assumptions: [
            `The simulation uses DRAFT ProgramVersion v${snapshot.version.version}.`,
            `Program timezone is ${snapshot.version.timezone}.`,
            'The dry-run uses read models and pure domain calculations only; it performs no business write and starts no worker.',
          ],
        };
      },
    );
  }
}
