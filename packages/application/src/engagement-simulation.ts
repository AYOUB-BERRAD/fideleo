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
  getVersion(
    tenantId: string,
    programId: string,
    versionId: string,
  ): Promise<ProgramVersionSnapshot>;
  listTiers(
    tenantId: string,
    programId: string,
    versionId: string,
  ): Promise<readonly TierDefinition[]>;
  listChallenges(
    tenantId: string,
    programId: string,
    versionId: string,
  ): Promise<readonly ChallengeDefinition[]>;
  listStreaks(
    tenantId: string,
    programId: string,
    versionId: string,
  ): Promise<readonly StreakRuleDefinition[]>;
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
  tier: TierSimulation | null;
  challenge: ChallengeSimulation | null;
  streak: StreakSimulation | null;
  assumptions: readonly string[];
}

export class SimulateEngagementDraft {
  constructor(private readonly source: EngagementSimulationSource) {}

  async execute(command: EngagementSimulationCommand): Promise<EngagementSimulationResult> {
    const snapshot = await this.source.getVersion(
      command.tenantId,
      command.programId,
      command.versionId,
    );
    if (snapshot.version.status !== 'DRAFT') {
      throw new EngagementSimulationError(
        'ENGAGEMENT_SIMULATION_NOT_DRAFT',
        'Only a DRAFT ProgramVersion can be simulated.',
      );
    }

    const [tiers, challenges, streaks] = await Promise.all([
      command.tier
        ? this.source.listTiers(command.tenantId, command.programId, command.versionId)
        : Promise.resolve([]),
      command.challenge
        ? this.source.listChallenges(command.tenantId, command.programId, command.versionId)
        : Promise.resolve([]),
      command.streak
        ? this.source.listStreaks(command.tenantId, command.programId, command.versionId)
        : Promise.resolve([]),
    ]);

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
      tier: command.tier ? simulateTier(tiers, command.tier.qualifyingUnits) : null,
      challenge:
        command.challenge && challengeDefinition
          ? simulateChallenge(challengeDefinition, command.challenge)
          : null,
      streak:
        command.streak && streakRule ? simulateStreak(streakRule, command.streak.periods) : null,
      assumptions: [
        `The simulation uses DRAFT ProgramVersion v${snapshot.version.version}.`,
        `Program timezone is ${snapshot.version.timezone}.`,
        'The dry-run uses read models and pure domain calculations only; it performs no business write and starts no worker.',
      ],
    };
  }
}
