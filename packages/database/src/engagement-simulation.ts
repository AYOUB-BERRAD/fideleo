import {
  ProgramError,
  type ChallengeDefinition,
  type ProgramVersionSnapshot,
  type StreakRuleDefinition,
  type TierDefinition,
} from '@fideleo/domain';
import type { Pool } from 'pg';
import { listChallengeDefinitionsInTransaction } from './challenges';
import { PostgresProgramTransaction } from './programs';
import { listStreakRuleDefinitionsInTransaction } from './streaks';
import { withTenantTransaction } from './tenant-context';
import { listTierDefinitionsInTransaction } from './tiers';

interface EngagementSimulationDraft {
  snapshot: ProgramVersionSnapshot;
  tiers: readonly TierDefinition[];
  challenges: readonly ChallengeDefinition[];
  streaks: readonly StreakRuleDefinition[];
}

interface EngagementSimulationReadInput {
  tenantId: string;
  programId: string;
  versionId: string;
  includeTiers: boolean;
  includeChallenges: boolean;
  includeStreaks: boolean;
}

/**
 * Holds the same program lock used by every DRAFT mutation and publication while the
 * application performs its pure calculation. A successful dry-run therefore observes one
 * coherent DRAFT and can never straddle its publication.
 */
export class PostgresEngagementSimulationSource {
  constructor(private readonly pool: Pool) {}

  withDraft<T>(
    input: EngagementSimulationReadInput,
    operation: (draft: EngagementSimulationDraft) => Promise<T> | T,
  ): Promise<T> {
    return withTenantTransaction(this.pool, input.tenantId, async (client) => {
      const programs = new PostgresProgramTransaction(client);
      const program = await programs.findProgram(input.programId, true);
      if (!program) {
        throw new ProgramError('PROGRAM_VERSION_NOT_FOUND', 'Program version was not found.');
      }
      const snapshot = await programs.findSnapshot(input.programId, input.versionId, true);
      if (!snapshot) {
        throw new ProgramError('PROGRAM_VERSION_NOT_FOUND', 'Program version was not found.');
      }

      const [tiers, challenges, streaks] = await Promise.all([
        input.includeTiers
          ? listTierDefinitionsInTransaction(client, input.programId, input.versionId)
          : Promise.resolve([]),
        input.includeChallenges
          ? listChallengeDefinitionsInTransaction(client, input.programId, input.versionId)
          : Promise.resolve([]),
        input.includeStreaks
          ? listStreakRuleDefinitionsInTransaction(client, input.programId, input.versionId)
          : Promise.resolve([]),
      ]);

      return operation({ snapshot, tiers, challenges, streaks });
    });
  }
}
