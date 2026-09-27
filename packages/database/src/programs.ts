import {
  ProgramError,
  reconstituteEarningRule,
  reconstituteLoyaltyProgram,
  reconstituteProgramVersion,
  type EarningRule,
  type EarningRuleConfig,
  type EarningRuleTrigger,
  type LoyaltyProgram,
  type LoyaltyProgramStatus,
  type ProgramMode,
  type ProgramRepository,
  type ProgramTransaction,
  type ProgramVersion,
  type ProgramVersionSnapshot,
  type ProgramVersionStatus,
} from '@fideleo/domain';
import type { Pool, PoolClient } from 'pg';
import { withTenantTransaction } from './tenant-context';

interface ProgramRow {
  id: string;
  tenant_id: string;
  name: string;
  status: LoyaltyProgramStatus;
  created_at: Date;
  updated_at: Date;
}

interface VersionRow {
  id: string;
  tenant_id: string;
  program_id: string;
  version: number;
  mode: ProgramMode;
  status: ProgramVersionStatus;
  timezone: string;
  effective_from: Date;
  expires_after_days: number | null;
  created_at: Date;
  updated_at: Date;
  published_at: Date | null;
  retired_at: Date | null;
}

interface RuleRow {
  id: string;
  tenant_id: string;
  program_version_id: string;
  priority: number;
  trigger: EarningRuleTrigger;
  config: EarningRuleConfig;
  created_at: Date;
  updated_at: Date;
}

function toProgram(row: ProgramRow): LoyaltyProgram {
  return reconstituteLoyaltyProgram({
    id: row.id,
    tenantId: row.tenant_id,
    name: row.name,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

function toVersion(row: VersionRow): ProgramVersion {
  return reconstituteProgramVersion({
    id: row.id,
    tenantId: row.tenant_id,
    programId: row.program_id,
    version: row.version,
    mode: row.mode,
    status: row.status,
    timezone: row.timezone,
    effectiveFrom: row.effective_from,
    expiresAfterDays: row.expires_after_days,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    publishedAt: row.published_at,
    retiredAt: row.retired_at,
  });
}

function toRule(row: RuleRow, mode: ProgramMode): EarningRule {
  return reconstituteEarningRule(
    {
      id: row.id,
      tenantId: row.tenant_id,
      programVersionId: row.program_version_id,
      priority: row.priority,
      trigger: row.trigger,
      config: row.config,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    },
    mode,
  );
}

function isConstraint(error: unknown, constraint: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === '23505' &&
    'constraint' in error &&
    error.constraint === constraint
  );
}

function postgresErrorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : undefined;
}

const versionColumns = `id, tenant_id, program_id, version, mode, status, timezone,
  effective_from, expires_after_days, created_at, updated_at, published_at, retired_at`;

export class PostgresProgramTransaction implements ProgramTransaction {
  constructor(private readonly client: PoolClient) {}

  async insertProgram(program: LoyaltyProgram): Promise<void> {
    try {
      await this.client.query(
        `INSERT INTO loyalty_program (
           id, tenant_id, name, status, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          program.id,
          program.tenantId,
          program.name,
          program.status,
          program.createdAt,
          program.updatedAt,
        ],
      );
    } catch (error) {
      if (isConstraint(error, 'loyalty_program_one_active_per_tenant_idx')) {
        throw new ProgramError(
          'PROGRAM_ALREADY_EXISTS',
          'An active loyalty program already exists for this tenant.',
        );
      }
      throw error;
    }
  }

  async findActiveProgram(lock = false): Promise<LoyaltyProgram | null> {
    const result = await this.client.query<ProgramRow>(
      `SELECT id, tenant_id, name, status, created_at, updated_at
       FROM loyalty_program
       WHERE status = 'ACTIVE'
       ORDER BY created_at, id
       LIMIT 1${lock ? ' FOR UPDATE' : ''}`,
    );
    return result.rows[0] ? toProgram(result.rows[0]) : null;
  }

  async findProgram(programId: string, lock = false): Promise<LoyaltyProgram | null> {
    const result = await this.client.query<ProgramRow>(
      `SELECT id, tenant_id, name, status, created_at, updated_at
       FROM loyalty_program
       WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [programId],
    );
    return result.rows[0] ? toProgram(result.rows[0]) : null;
  }

  async nextVersion(programId: string): Promise<number> {
    const result = await this.client.query<{ next_version: number }>(
      `SELECT COALESCE(MAX(version), 0) + 1 AS next_version
       FROM program_version WHERE program_id = $1`,
      [programId],
    );
    return result.rows[0]!.next_version;
  }

  async insertVersion(version: ProgramVersion): Promise<void> {
    await this.client.query(
      `INSERT INTO program_version (
         id, tenant_id, program_id, version, mode, status, timezone, effective_from,
         expires_after_days, created_at, updated_at, published_at, retired_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        version.id,
        version.tenantId,
        version.programId,
        version.version,
        version.mode,
        version.status,
        version.timezone,
        version.effectiveFrom,
        version.expiresAfterDays,
        version.createdAt,
        version.updatedAt,
        version.publishedAt,
        version.retiredAt,
      ],
    );
  }

  async findVersion(
    programId: string,
    versionId: string,
    lock = false,
  ): Promise<ProgramVersion | null> {
    const result = await this.client.query<VersionRow>(
      `SELECT ${versionColumns} FROM program_version
       WHERE program_id = $1 AND id = $2${lock ? ' FOR UPDATE' : ''}`,
      [programId, versionId],
    );
    return result.rows[0] ? toVersion(result.rows[0]) : null;
  }

  private async rulesFor(version: ProgramVersion): Promise<EarningRule[]> {
    const result = await this.client.query<RuleRow>(
      `SELECT id, tenant_id, program_version_id, priority, trigger, config,
              created_at, updated_at
       FROM earning_rule
       WHERE program_version_id = $1
       ORDER BY priority, id`,
      [version.id],
    );
    return result.rows.map((row) => toRule(row, version.mode));
  }

  async listVersions(programId: string): Promise<ProgramVersionSnapshot[]> {
    const result = await this.client.query<VersionRow>(
      `SELECT ${versionColumns} FROM program_version
       WHERE program_id = $1 ORDER BY version DESC`,
      [programId],
    );
    return Promise.all(
      result.rows.map(async (row) => {
        const version = toVersion(row);
        return { version, rules: await this.rulesFor(version) };
      }),
    );
  }

  async updateDraft(version: ProgramVersion): Promise<void> {
    let rowCount: number | null;
    try {
      const result = await this.client.query(
        `UPDATE program_version
       SET mode = $3, timezone = $4, effective_from = $5,
           expires_after_days = $6, updated_at = $7
       WHERE tenant_id = $1 AND id = $2 AND status = 'DRAFT'`,
        [
          version.tenantId,
          version.id,
          version.mode,
          version.timezone,
          version.effectiveFrom,
          version.expiresAfterDays,
          version.updatedAt,
        ],
      );
      rowCount = result.rowCount;
    } catch (error) {
      if (postgresErrorCode(error) === 'P7408')
        throw new ProgramError(
          'ONBOARDING_PUBLICATION_IN_PROGRESS',
          'Onboarding publication is in progress.',
        );
      throw error;
    }
    if (rowCount !== 1)
      throw new ProgramError('PROGRAM_VERSION_NOT_DRAFT', 'Only a DRAFT can be modified.');
  }

  async replaceRules(version: ProgramVersion, rules: readonly EarningRule[]): Promise<void> {
    try {
      const current = await this.findVersion(version.programId, version.id);
      if (!current)
        throw new ProgramError('PROGRAM_VERSION_NOT_FOUND', 'Program version was not found.');
      if (current.status !== 'DRAFT')
        throw new ProgramError('PROGRAM_VERSION_NOT_DRAFT', 'Only a DRAFT can be modified.');
      await this.client.query('DELETE FROM earning_rule WHERE program_version_id = $1', [
        version.id,
      ]);
      for (const rule of rules) {
        await this.client.query(
          `INSERT INTO earning_rule (
           id, tenant_id, program_version_id, priority, trigger, config, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            rule.id,
            rule.tenantId,
            rule.programVersionId,
            rule.priority,
            rule.trigger,
            rule.config,
            rule.createdAt,
            rule.updatedAt,
          ],
        );
      }
    } catch (error) {
      if (postgresErrorCode(error) === 'P7408')
        throw new ProgramError(
          'ONBOARDING_PUBLICATION_IN_PROGRESS',
          'Onboarding publication is in progress.',
        );
      throw error;
    }
  }

  async findSnapshot(
    programId: string,
    versionId: string,
    lock = false,
  ): Promise<ProgramVersionSnapshot | null> {
    const version = await this.findVersion(programId, versionId, lock);
    return version ? { version, rules: await this.rulesFor(version) } : null;
  }

  async publishDraft(
    tenantId: string,
    programId: string,
    versionId: string,
    expectedPublishedVersion: number,
    now: Date,
  ): Promise<void> {
    try {
      await this.client.query('SELECT fideleo_publish_program_version($1, $2, $3, $4, $5)', [
        tenantId,
        programId,
        versionId,
        expectedPublishedVersion,
        now,
      ]);
    } catch (error) {
      const code = postgresErrorCode(error);
      if (code === 'P2801')
        throw new ProgramError(
          'PROGRAM_VERSION_PRECONDITION_FAILED',
          'Published program version does not match If-Match.',
        );
      if (code === 'P2802')
        throw new ProgramError('PROGRAM_VERSION_NOT_FOUND', 'Program version was not found.');
      if (code === 'P2803')
        throw new ProgramError('PROGRAM_VERSION_NOT_DRAFT', 'Only a DRAFT can be published.');
      if (code === 'P2804')
        throw new ProgramError(
          'PROGRAM_DRAFT_INCOMPLETE',
          'At least one earning rule is required.',
        );
      if (code === 'P2805')
        throw new ProgramError(
          'PROGRAM_RULE_INCOMPATIBLE',
          'Earning rule is incompatible with program mode.',
        );
      if (code === 'P4201')
        throw new ProgramError(
          'PROGRAM_TIER_INVALID',
          'Tier definitions must have valid benefits and strictly increasing thresholds.',
        );
      throw error;
    }
  }
}

export class PostgresProgramRepository implements ProgramRepository {
  constructor(private readonly pool: Pool) {}

  transaction<T>(
    tenantId: string,
    operation: (transaction: ProgramTransaction) => Promise<T>,
  ): Promise<T> {
    return withTenantTransaction(this.pool, tenantId, (client) =>
      operation(new PostgresProgramTransaction(client)),
    );
  }
}
