import {
  createEarningRule,
  createLoyaltyProgram,
  createProgramVersion,
  previewProgramVersion,
  ProgramError,
  reconstituteProgramVersion,
  type EarningRuleConfig,
  type EarningRuleTrigger,
  type LoyaltyProgram,
  type ProgramMode,
  type ProgramPreview,
  type ProgramRepository,
  type ProgramVersionSnapshot,
} from '@fideleo/domain';

export interface ProgramUseCaseDependencies {
  repository: ProgramRepository;
  newId: () => string;
  now: () => Date;
}

export interface CreateProgramCommand {
  id?: string;
  tenantId: string;
  name: string;
}

export interface CreateDraftCommand {
  id?: string;
  tenantId: string;
  programId: string;
  mode: ProgramMode;
  timezone: string;
  effectiveFrom: Date;
  expiresAfterDays?: number | null;
}

export interface UpdateDraftCommand {
  tenantId: string;
  programId: string;
  versionId: string;
  mode?: ProgramMode;
  timezone?: string;
  effectiveFrom?: Date;
  expiresAfterDays?: number | null;
}

export interface EarningRuleInput {
  priority: number;
  trigger: EarningRuleTrigger;
  config: EarningRuleConfig;
}

export interface ReplaceRulesCommand {
  tenantId: string;
  programId: string;
  versionId: string;
  rules: readonly EarningRuleInput[];
}

export interface UpdateDraftConfigurationCommand extends UpdateDraftCommand {
  rules: readonly EarningRuleInput[];
}

export interface PublishDraftCommand {
  tenantId: string;
  programId: string;
  versionId: string;
  expectedPublishedVersion: number;
  expectedDraftUpdatedAt?: number;
}

function assertDraft(snapshot: ProgramVersionSnapshot): void {
  if (snapshot.version.status !== 'DRAFT') {
    throw new ProgramError('PROGRAM_VERSION_NOT_DRAFT', 'Only a DRAFT can be modified.');
  }
}

function nextDraftRevision(current: Date, observedNow: Date): Date {
  return new Date(Math.max(observedNow.getTime(), current.getTime() + 1));
}

export class CreateLoyaltyProgram {
  constructor(private readonly dependencies: ProgramUseCaseDependencies) {}

  execute(command: CreateProgramCommand): Promise<LoyaltyProgram> {
    return this.dependencies.repository.transaction(command.tenantId, async (transaction) => {
      const existing = await transaction.findActiveProgram(true);
      if (existing)
        throw new ProgramError(
          'PROGRAM_ALREADY_EXISTS',
          'An active loyalty program already exists for this tenant.',
        );
      const program = createLoyaltyProgram({
        ...command,
        id: command.id ?? this.dependencies.newId(),
        now: this.dependencies.now(),
      });
      await transaction.insertProgram(program);
      return program;
    });
  }
}

export class GetActiveLoyaltyProgram {
  constructor(private readonly dependencies: ProgramUseCaseDependencies) {}

  execute(tenantId: string): Promise<LoyaltyProgram> {
    return this.dependencies.repository.transaction(tenantId, async (transaction) => {
      const program = await transaction.findActiveProgram();
      if (!program) throw new ProgramError('PROGRAM_NOT_FOUND', 'Loyalty program was not found.');
      return program;
    });
  }
}

export class ListProgramVersions {
  constructor(private readonly dependencies: ProgramUseCaseDependencies) {}

  execute(tenantId: string, programId: string): Promise<ProgramVersionSnapshot[]> {
    return this.dependencies.repository.transaction(tenantId, async (transaction) => {
      const program = await transaction.findProgram(programId);
      if (!program) throw new ProgramError('PROGRAM_NOT_FOUND', 'Loyalty program was not found.');
      return transaction.listVersions(programId);
    });
  }
}

export class CreateProgramDraft {
  constructor(private readonly dependencies: ProgramUseCaseDependencies) {}

  execute(command: CreateDraftCommand): Promise<ProgramVersionSnapshot> {
    return this.dependencies.repository.transaction(command.tenantId, async (transaction) => {
      const program = await transaction.findProgram(command.programId, true);
      if (!program) throw new ProgramError('PROGRAM_NOT_FOUND', 'Loyalty program was not found.');
      const version = createProgramVersion({
        ...command,
        id: command.id ?? this.dependencies.newId(),
        version: await transaction.nextVersion(program.id),
        now: this.dependencies.now(),
      });
      await transaction.insertVersion(version);
      return { version, rules: [] };
    });
  }
}

export class GetProgramVersion {
  constructor(private readonly dependencies: ProgramUseCaseDependencies) {}

  execute(tenantId: string, programId: string, versionId: string): Promise<ProgramVersionSnapshot> {
    return this.dependencies.repository.transaction(tenantId, async (transaction) => {
      const snapshot = await transaction.findSnapshot(programId, versionId);
      if (!snapshot)
        throw new ProgramError('PROGRAM_VERSION_NOT_FOUND', 'Program version was not found.');
      return snapshot;
    });
  }
}

export class UpdateProgramDraft {
  constructor(private readonly dependencies: ProgramUseCaseDependencies) {}

  execute(command: UpdateDraftCommand): Promise<ProgramVersionSnapshot> {
    return this.dependencies.repository.transaction(command.tenantId, async (transaction) => {
      const program = await transaction.findProgram(command.programId, true);
      if (!program) throw new ProgramError('PROGRAM_NOT_FOUND', 'Loyalty program was not found.');
      const snapshot = await transaction.findSnapshot(command.programId, command.versionId);
      if (!snapshot)
        throw new ProgramError('PROGRAM_VERSION_NOT_FOUND', 'Program version was not found.');
      assertDraft(snapshot);
      const updated = reconstituteProgramVersion({
        ...snapshot.version,
        mode: command.mode ?? snapshot.version.mode,
        timezone: command.timezone ?? snapshot.version.timezone,
        effectiveFrom: command.effectiveFrom ?? snapshot.version.effectiveFrom,
        expiresAfterDays:
          command.expiresAfterDays === undefined
            ? snapshot.version.expiresAfterDays
            : command.expiresAfterDays,
        updatedAt: nextDraftRevision(snapshot.version.updatedAt, this.dependencies.now()),
      });
      for (const rule of snapshot.rules) {
        createEarningRule({ ...rule, mode: updated.mode, now: rule.createdAt });
      }
      await transaction.updateDraft(updated);
      return { version: updated, rules: snapshot.rules };
    });
  }
}

export class ReplaceProgramRules {
  constructor(private readonly dependencies: ProgramUseCaseDependencies) {}

  execute(command: ReplaceRulesCommand): Promise<ProgramVersionSnapshot> {
    return this.dependencies.repository.transaction(command.tenantId, async (transaction) => {
      const program = await transaction.findProgram(command.programId, true);
      if (!program) throw new ProgramError('PROGRAM_NOT_FOUND', 'Loyalty program was not found.');
      const snapshot = await transaction.findSnapshot(command.programId, command.versionId);
      if (!snapshot)
        throw new ProgramError('PROGRAM_VERSION_NOT_FOUND', 'Program version was not found.');
      assertDraft(snapshot);
      const priorities = new Set<number>();
      const timestamp = nextDraftRevision(snapshot.version.updatedAt, this.dependencies.now());
      const rules = command.rules.map((input) => {
        if (priorities.has(input.priority))
          throw new ProgramError('PROGRAM_RULE_INVALID', 'Earning rule priorities must be unique.');
        priorities.add(input.priority);
        return createEarningRule({
          ...input,
          id: this.dependencies.newId(),
          tenantId: command.tenantId,
          programVersionId: command.versionId,
          mode: snapshot.version.mode,
          now: timestamp,
        });
      });
      const updated = reconstituteProgramVersion({
        ...snapshot.version,
        updatedAt: timestamp,
      });
      await transaction.updateDraft(updated);
      await transaction.replaceRules(updated, rules);
      return { version: updated, rules };
    });
  }
}

export class UpdateProgramDraftConfiguration {
  constructor(private readonly dependencies: ProgramUseCaseDependencies) {}

  execute(command: UpdateDraftConfigurationCommand): Promise<ProgramVersionSnapshot> {
    return this.dependencies.repository.transaction(command.tenantId, async (transaction) => {
      const program = await transaction.findProgram(command.programId, true);
      if (!program) throw new ProgramError('PROGRAM_NOT_FOUND', 'Loyalty program was not found.');
      const snapshot = await transaction.findSnapshot(command.programId, command.versionId);
      if (!snapshot)
        throw new ProgramError('PROGRAM_VERSION_NOT_FOUND', 'Program version was not found.');
      assertDraft(snapshot);
      const timestamp = nextDraftRevision(snapshot.version.updatedAt, this.dependencies.now());
      const updated = reconstituteProgramVersion({
        ...snapshot.version,
        mode: command.mode ?? snapshot.version.mode,
        timezone: command.timezone ?? snapshot.version.timezone,
        effectiveFrom: command.effectiveFrom ?? snapshot.version.effectiveFrom,
        expiresAfterDays:
          command.expiresAfterDays === undefined
            ? snapshot.version.expiresAfterDays
            : command.expiresAfterDays,
        updatedAt: timestamp,
      });
      const priorities = new Set<number>();
      const rules = command.rules.map((input) => {
        if (priorities.has(input.priority))
          throw new ProgramError('PROGRAM_RULE_INVALID', 'Earning rule priorities must be unique.');
        priorities.add(input.priority);
        return createEarningRule({
          ...input,
          id: this.dependencies.newId(),
          tenantId: command.tenantId,
          programVersionId: command.versionId,
          mode: updated.mode,
          now: timestamp,
        });
      });
      // Remove mode-bound rules inside the same transaction before changing the
      // ProgramVersion mode; the final replacement below restores them atomically.
      await transaction.replaceRules(snapshot.version, []);
      await transaction.updateDraft(updated);
      await transaction.replaceRules(updated, rules);
      return { version: updated, rules };
    });
  }
}

export interface ProgramPreviewWithRevision extends ProgramPreview {
  draftUpdatedAt: Date;
}

export class PreviewProgramDraft {
  constructor(private readonly dependencies: ProgramUseCaseDependencies) {}

  execute(
    tenantId: string,
    programId: string,
    versionId: string,
  ): Promise<ProgramPreviewWithRevision> {
    return this.dependencies.repository.transaction(tenantId, async (transaction) => {
      const program = await transaction.findProgram(programId, true);
      if (!program) throw new ProgramError('PROGRAM_NOT_FOUND', 'Loyalty program was not found.');
      const snapshot = await transaction.findSnapshot(programId, versionId);
      if (!snapshot)
        throw new ProgramError('PROGRAM_VERSION_NOT_FOUND', 'Program version was not found.');
      return {
        ...previewProgramVersion(snapshot),
        draftUpdatedAt: snapshot.version.updatedAt,
      };
    });
  }
}

export class PublishProgramDraft {
  constructor(private readonly dependencies: ProgramUseCaseDependencies) {}

  execute(command: PublishDraftCommand): Promise<ProgramVersionSnapshot> {
    return this.dependencies.repository.transaction(command.tenantId, async (transaction) => {
      const program = await transaction.findProgram(command.programId, true);
      if (!program) throw new ProgramError('PROGRAM_NOT_FOUND', 'Loyalty program was not found.');
      const draft = await transaction.findSnapshot(program.id, command.versionId);
      if (!draft)
        throw new ProgramError('PROGRAM_VERSION_NOT_FOUND', 'Program version was not found.');
      assertDraft(draft);
      if (
        command.expectedDraftUpdatedAt !== undefined &&
        draft.version.updatedAt.getTime() !== command.expectedDraftUpdatedAt
      ) {
        throw new ProgramError(
          'PROGRAM_VERSION_PRECONDITION_FAILED',
          'DRAFT revision does not match If-Draft-Match.',
        );
      }
      previewProgramVersion(draft);
      const now = this.dependencies.now();
      // Publier retire aussitôt la version en cours : avec une prise d'effet future, le commerce
      // resterait sans règle, adhésions et passages refusés, jusqu'à cette date (FID-99).
      if (command.expectedPublishedVersion > 0 && draft.version.effectiveFrom > now)
        throw new ProgramError(
          'PROGRAM_INVALID',
          'A replacement version cannot take effect after its publication.',
        );
      await transaction.publishDraft(
        command.tenantId,
        program.id,
        draft.version.id,
        command.expectedPublishedVersion,
        now,
      );
      const result = await transaction.findSnapshot(program.id, draft.version.id);
      if (!result)
        throw new ProgramError('PROGRAM_VERSION_NOT_FOUND', 'Program version was not found.');
      return result;
    });
  }
}
