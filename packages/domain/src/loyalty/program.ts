export const loyaltyProgramStatuses = ['ACTIVE', 'RETIRED'] as const;
export type LoyaltyProgramStatus = (typeof loyaltyProgramStatuses)[number];

export const programModes = ['POINTS', 'VISITS'] as const;
export type ProgramMode = (typeof programModes)[number];

export const programVersionStatuses = ['DRAFT', 'PUBLISHED', 'RETIRED'] as const;
export type ProgramVersionStatus = (typeof programVersionStatuses)[number];

export const maximumExpirationDays = 36_500;

export const earningRuleTriggers = ['QUALIFYING_ACTIVITY'] as const;
export type EarningRuleTrigger = (typeof earningRuleTriggers)[number];

export interface FixedPointsRuleConfig {
  type: 'FIXED_POINTS';
  units: number;
}

export interface FixedVisitRuleConfig {
  type: 'FIXED_VISIT';
}

export type EarningRuleConfig = FixedPointsRuleConfig | FixedVisitRuleConfig;

export interface LoyaltyProgram {
  id: string;
  tenantId: string;
  name: string;
  status: LoyaltyProgramStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProgramVersion {
  id: string;
  tenantId: string;
  programId: string;
  version: number;
  mode: ProgramMode;
  status: ProgramVersionStatus;
  timezone: string;
  effectiveFrom: Date;
  expiresAfterDays: number | null;
  createdAt: Date;
  updatedAt: Date;
  publishedAt: Date | null;
  retiredAt: Date | null;
}

export interface EarningRule {
  id: string;
  tenantId: string;
  programVersionId: string;
  priority: number;
  trigger: EarningRuleTrigger;
  config: EarningRuleConfig;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProgramVersionSnapshot {
  version: ProgramVersion;
  rules: readonly EarningRule[];
}

export interface PreviewExplanation {
  ruleId: string;
  priority: number;
  type: EarningRuleConfig['type'];
  applied: true;
  units: number;
}

export interface ProgramPreview {
  mode: ProgramMode;
  units: number;
  explanations: readonly PreviewExplanation[];
}

export interface ProgramEarning {
  mode: ProgramMode;
  units: number;
  explanations: readonly PreviewExplanation[];
}

export type ProgramErrorCode =
  | 'ONBOARDING_PUBLICATION_IN_PROGRESS'
  | 'PROGRAM_EXPIRATION_POLICY_INVALID'
  | 'PROGRAM_ALREADY_EXISTS'
  | 'PROGRAM_DRAFT_INCOMPLETE'
  | 'PROGRAM_INVALID'
  | 'PROGRAM_NOT_FOUND'
  | 'PROGRAM_RULE_INCOMPATIBLE'
  | 'PROGRAM_RULE_INVALID'
  | 'PROGRAM_TIER_INVALID'
  | 'PROGRAM_VERSION_NOT_DRAFT'
  | 'PROGRAM_VERSION_NOT_FOUND'
  | 'PROGRAM_VERSION_PRECONDITION_FAILED';

export class ProgramError extends Error {
  constructor(
    readonly code: ProgramErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ProgramError';
  }
}

function invalid(message: string): never {
  throw new ProgramError('PROGRAM_INVALID', message);
}

export function validateExpirationDays(value: number | null): number | null {
  if (
    value !== null &&
    (!Number.isSafeInteger(value) || value < 1 || value > maximumExpirationDays)
  ) {
    throw new ProgramError(
      'PROGRAM_EXPIRATION_POLICY_INVALID',
      `Expiration days must be an integer between 1 and ${maximumExpirationDays}.`,
    );
  }
  return value;
}

function copyDate(value: Date, field: string): Date {
  if (Number.isNaN(value.getTime())) return invalid(`${field} is invalid.`);
  return new Date(value);
}

function validateName(value: string): string {
  const name = value.trim();
  if (name.length < 1 || name.length > 120)
    return invalid('Program name must contain 1 to 120 characters.');
  return name;
}

export function validateProgramTimezone(value: string): string {
  if (value.length > 100) return invalid('Program timezone is invalid.');
  try {
    new Intl.DateTimeFormat('en', { timeZone: value }).format();
    return value;
  } catch {
    return invalid('Program timezone must be a valid IANA timezone.');
  }
}

export function createLoyaltyProgram(input: {
  id: string;
  tenantId: string;
  name: string;
  now: Date;
}): LoyaltyProgram {
  const now = copyDate(input.now, 'Program timestamp');
  return {
    id: input.id,
    tenantId: input.tenantId,
    name: validateName(input.name),
    status: 'ACTIVE',
    createdAt: now,
    updatedAt: new Date(now),
  };
}

export function reconstituteLoyaltyProgram(program: LoyaltyProgram): LoyaltyProgram {
  const base = createLoyaltyProgram({
    id: program.id,
    tenantId: program.tenantId,
    name: program.name,
    now: program.createdAt,
  });
  if (!loyaltyProgramStatuses.includes(program.status) || program.updatedAt < program.createdAt)
    return invalid('Stored loyalty program is invalid.');
  return { ...base, status: program.status, updatedAt: new Date(program.updatedAt) };
}

export function createProgramVersion(input: {
  id: string;
  tenantId: string;
  programId: string;
  version: number;
  mode: ProgramMode;
  timezone: string;
  effectiveFrom: Date;
  expiresAfterDays?: number | null;
  now: Date;
}): ProgramVersion {
  if (!Number.isSafeInteger(input.version) || input.version < 1)
    return invalid('Program version number is invalid.');
  if (!programModes.includes(input.mode)) return invalid('Program mode is invalid.');
  const now = copyDate(input.now, 'Program version timestamp');
  return {
    id: input.id,
    tenantId: input.tenantId,
    programId: input.programId,
    version: input.version,
    mode: input.mode,
    status: 'DRAFT',
    timezone: validateProgramTimezone(input.timezone),
    effectiveFrom: copyDate(input.effectiveFrom, 'Program effective date'),
    expiresAfterDays: validateExpirationDays(input.expiresAfterDays ?? null),
    createdAt: now,
    updatedAt: new Date(now),
    publishedAt: null,
    retiredAt: null,
  };
}

export function reconstituteProgramVersion(version: ProgramVersion): ProgramVersion {
  const base = createProgramVersion({
    id: version.id,
    tenantId: version.tenantId,
    programId: version.programId,
    version: version.version,
    mode: version.mode,
    timezone: version.timezone,
    effectiveFrom: version.effectiveFrom,
    expiresAfterDays: version.expiresAfterDays,
    now: version.createdAt,
  });
  if (
    !programVersionStatuses.includes(version.status) ||
    version.updatedAt < version.createdAt ||
    (version.status === 'DRAFT' && (version.publishedAt !== null || version.retiredAt !== null)) ||
    (version.status === 'PUBLISHED' &&
      (version.publishedAt === null || version.retiredAt !== null)) ||
    (version.status === 'RETIRED' && (version.publishedAt === null || version.retiredAt === null))
  ) {
    return invalid('Stored program version is invalid.');
  }
  return {
    ...base,
    status: version.status,
    updatedAt: new Date(version.updatedAt),
    publishedAt: version.publishedAt ? new Date(version.publishedAt) : null,
    retiredAt: version.retiredAt ? new Date(version.retiredAt) : null,
  };
}

export function validateEarningRuleConfig(
  mode: ProgramMode,
  trigger: EarningRuleTrigger,
  config: EarningRuleConfig,
): EarningRuleConfig {
  if (!earningRuleTriggers.includes(trigger))
    throw new ProgramError('PROGRAM_RULE_INVALID', 'Earning rule trigger is invalid.');
  if (!config || typeof config !== 'object' || !('type' in config))
    throw new ProgramError('PROGRAM_RULE_INVALID', 'Earning rule config is invalid.');
  if (config.type === 'FIXED_POINTS') {
    if (mode !== 'POINTS')
      throw new ProgramError(
        'PROGRAM_RULE_INCOMPATIBLE',
        'FIXED_POINTS rules require POINTS mode.',
      );
    if (!Number.isSafeInteger(config.units) || config.units < 1 || config.units > 1_000_000)
      throw new ProgramError(
        'PROGRAM_RULE_INVALID',
        'FIXED_POINTS units must be an integer between 1 and 1000000.',
      );
    if (Object.keys(config).some((key) => key !== 'type' && key !== 'units'))
      throw new ProgramError('PROGRAM_RULE_INVALID', 'Earning rule config has unknown fields.');
    return { type: 'FIXED_POINTS', units: config.units };
  }
  if (config.type === 'FIXED_VISIT') {
    if (mode !== 'VISITS')
      throw new ProgramError('PROGRAM_RULE_INCOMPATIBLE', 'FIXED_VISIT rules require VISITS mode.');
    if (Object.keys(config).some((key) => key !== 'type'))
      throw new ProgramError('PROGRAM_RULE_INVALID', 'Earning rule config has unknown fields.');
    return { type: 'FIXED_VISIT' };
  }
  throw new ProgramError('PROGRAM_RULE_INVALID', 'Earning rule type is invalid.');
}

export function createEarningRule(input: {
  id: string;
  tenantId: string;
  programVersionId: string;
  priority: number;
  trigger: EarningRuleTrigger;
  config: EarningRuleConfig;
  mode: ProgramMode;
  now: Date;
}): EarningRule {
  if (!Number.isSafeInteger(input.priority) || input.priority < 1 || input.priority > 10_000)
    throw new ProgramError(
      'PROGRAM_RULE_INVALID',
      'Earning rule priority must be an integer between 1 and 10000.',
    );
  const now = copyDate(input.now, 'Earning rule timestamp');
  return {
    id: input.id,
    tenantId: input.tenantId,
    programVersionId: input.programVersionId,
    priority: input.priority,
    trigger: input.trigger,
    config: validateEarningRuleConfig(input.mode, input.trigger, input.config),
    createdAt: now,
    updatedAt: new Date(now),
  };
}

export function reconstituteEarningRule(rule: EarningRule, mode: ProgramMode): EarningRule {
  const base = createEarningRule({ ...rule, mode, now: rule.createdAt });
  if (rule.updatedAt < rule.createdAt)
    throw new ProgramError('PROGRAM_RULE_INVALID', 'Stored earning rule is invalid.');
  return { ...base, updatedAt: new Date(rule.updatedAt) };
}

export function calculateProgramEarning(snapshot: ProgramVersionSnapshot): ProgramEarning {
  const rules = [...snapshot.rules].sort(
    (left, right) => left.priority - right.priority || left.id.localeCompare(right.id),
  );
  if (rules.length === 0)
    throw new ProgramError('PROGRAM_DRAFT_INCOMPLETE', 'At least one earning rule is required.');
  const priorities = new Set<number>();
  const explanations = rules.map((rule) => {
    if (priorities.has(rule.priority))
      throw new ProgramError('PROGRAM_RULE_INVALID', 'Earning rule priorities must be unique.');
    priorities.add(rule.priority);
    const config = validateEarningRuleConfig(snapshot.version.mode, rule.trigger, rule.config);
    const units = config.type === 'FIXED_POINTS' ? config.units : 1;
    return {
      ruleId: rule.id,
      priority: rule.priority,
      type: config.type,
      applied: true as const,
      units,
    };
  });
  const units = explanations.reduce((sum, explanation) => sum + explanation.units, 0);
  if (!Number.isSafeInteger(units))
    throw new ProgramError('PROGRAM_RULE_INVALID', 'Preview units exceed the safe integer range.');
  return { mode: snapshot.version.mode, units, explanations };
}

export function previewProgramVersion(snapshot: ProgramVersionSnapshot): ProgramPreview {
  if (snapshot.version.status !== 'DRAFT')
    throw new ProgramError('PROGRAM_VERSION_NOT_DRAFT', 'Only a DRAFT can be previewed.');
  return calculateProgramEarning(snapshot);
}

export interface ProgramTransaction {
  insertProgram(program: LoyaltyProgram): Promise<void>;
  findActiveProgram(lock?: boolean): Promise<LoyaltyProgram | null>;
  findProgram(programId: string, lock?: boolean): Promise<LoyaltyProgram | null>;
  nextVersion(programId: string): Promise<number>;
  insertVersion(version: ProgramVersion): Promise<void>;
  findVersion(programId: string, versionId: string, lock?: boolean): Promise<ProgramVersion | null>;
  listVersions(programId: string): Promise<ProgramVersionSnapshot[]>;
  updateDraft(version: ProgramVersion): Promise<void>;
  replaceRules(version: ProgramVersion, rules: readonly EarningRule[]): Promise<void>;
  findSnapshot(
    programId: string,
    versionId: string,
    lock?: boolean,
  ): Promise<ProgramVersionSnapshot | null>;
  publishDraft(
    tenantId: string,
    programId: string,
    versionId: string,
    expectedPublishedVersion: number,
    now: Date,
  ): Promise<void>;
}

export interface ProgramRepository {
  transaction<T>(
    tenantId: string,
    operation: (transaction: ProgramTransaction) => Promise<T>,
  ): Promise<T>;
}
