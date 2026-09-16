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
  tenantId: string;
  name: string;
}

export interface CreateDraftCommand {
  tenantId: string;
  programId: string;
  mode: ProgramMode;
  timezone: string;
  effectiveFrom: Date;
}

export interface UpdateDraftCommand {
  tenantId: string;
  programId: string;
  versionId: string;
  mode?: ProgramMode;
  timezone?: string;
  effectiveFrom?: Date;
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

export interface PublishDraftCommand {
  tenantId: string;
  programId: string;
  versionId: string;
  expectedPublishedVersion: number;
}

function assertDraft(snapshot: ProgramVersionSnapshot): void {
  if (snapshot.version.status !== 'DRAFT') {
    throw new ProgramError('PROGRAM_VERSION_NOT_DRAFT', 'Only a DRAFT can be modified.');
  }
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
        id: this.dependencies.newId(),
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
        id: this.dependencies.newId(),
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
        updatedAt: this.dependencies.now(),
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
      const timestamp = this.dependencies.now();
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
      await transaction.replaceRules(snapshot.version, rules);
      return { version: snapshot.version, rules };
    });
  }
}

export class PreviewProgramDraft {
  constructor(private readonly dependencies: ProgramUseCaseDependencies) {}

  execute(tenantId: string, programId: string, versionId: string): Promise<ProgramPreview> {
    return this.dependencies.repository.transaction(tenantId, async (transaction) => {
      const program = await transaction.findProgram(programId, true);
      if (!program) throw new ProgramError('PROGRAM_NOT_FOUND', 'Loyalty program was not found.');
      const snapshot = await transaction.findSnapshot(programId, versionId);
      if (!snapshot)
        throw new ProgramError('PROGRAM_VERSION_NOT_FOUND', 'Program version was not found.');
      return previewProgramVersion(snapshot);
    });
  }
}

export class PublishProgramDraft {
  constructor(private readonly dependencies: ProgramUseCaseDependencies) {}

  execute(command: PublishDraftCommand): Promise<ProgramVersionSnapshot> {
    return this.dependencies.repository.transaction(command.tenantId, async (transaction) => {
      const program = await transaction.findProgram(command.programId, true);
      if (!program) throw new ProgramError('PROGRAM_NOT_FOUND', 'Loyalty program was not found.');
      const published = await transaction.findPublishedVersion(program.id);
      if ((published?.version ?? 0) !== command.expectedPublishedVersion) {
        throw new ProgramError(
          'PROGRAM_VERSION_PRECONDITION_FAILED',
          'Published program version does not match If-Match.',
        );
      }
      const draft = await transaction.findSnapshot(program.id, command.versionId);
      if (!draft)
        throw new ProgramError('PROGRAM_VERSION_NOT_FOUND', 'Program version was not found.');
      assertDraft(draft);
      previewProgramVersion(draft);
      const now = this.dependencies.now();
      if (published) await transaction.retireVersion(published.id, now);
      await transaction.publishVersion(draft.version.id, now);
      const result = await transaction.findSnapshot(program.id, draft.version.id);
      if (!result)
        throw new ProgramError('PROGRAM_VERSION_NOT_FOUND', 'Program version was not found.');
      return result;
    });
  }
}
