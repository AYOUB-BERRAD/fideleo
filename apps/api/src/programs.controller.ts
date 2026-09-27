import { randomUUID } from 'node:crypto';
import {
  CreateLoyaltyProgram,
  CreateProgramDraft,
  GetActiveLoyaltyProgram,
  GetProgramVersion,
  ListProgramVersions,
  PreviewProgramDraft,
  PublishProgramDraft,
  ReplaceProgramRules,
  UpdateProgramDraft,
  UpdateProgramDraftConfiguration,
} from '@fideleo/application';
import { parseApiEnvironment } from '@fideleo/config';
import {
  parseCreateLoyaltyProgramRequest,
  parseCreateProgramDraftRequest,
  parseReplaceProgramRulesRequest,
  parseUpdateProgramDraftRequest,
  parseUpdateProgramDraftConfigurationRequest,
  type LoyaltyProgramResponse,
  type ProgramPreviewResponse,
  type ProgramVersionListResponse,
  type ProgramVersionResponse,
} from '@fideleo/contracts';
import { PostgresProgramRepository } from '@fideleo/database';
import {
  ProgramError,
  StaffAccessError,
  type LoyaltyProgram,
  type ProgramPreview,
  type ProgramVersionSnapshot,
} from '@fideleo/domain';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Injectable,
  type OnModuleDestroy,
  Param,
  Patch,
  Post,
  Put,
  Res,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { Pool } from 'pg';
import { AuthenticationError, CurrentIdentity, type AuthenticatedIdentity } from './authentication';
import { asValidationErrors, isUuid, problem, requestId } from './problem';
import { mapAccessError, StaffAuthorization } from './staff-authorization';

function programResponse(program: LoyaltyProgram): LoyaltyProgramResponse {
  return {
    id: program.id,
    name: program.name,
    status: program.status,
    createdAt: program.createdAt.toISOString(),
    updatedAt: program.updatedAt.toISOString(),
  };
}

function versionResponse(snapshot: ProgramVersionSnapshot): ProgramVersionResponse {
  const version = snapshot.version;
  return {
    id: version.id,
    programId: version.programId,
    version: version.version,
    mode: version.mode,
    status: version.status,
    timezone: version.timezone,
    effectiveFrom: version.effectiveFrom.toISOString(),
    expiresAfterDays: null,
    expirationPolicy:
      version.expiresAfterDays === null
        ? { kind: 'NEVER' }
        : { kind: 'AFTER_DAYS', days: version.expiresAfterDays },
    createdAt: version.createdAt.toISOString(),
    updatedAt: version.updatedAt.toISOString(),
    publishedAt: version.publishedAt?.toISOString() ?? null,
    retiredAt: version.retiredAt?.toISOString() ?? null,
    rules: snapshot.rules.map((rule) => ({
      id: rule.id,
      priority: rule.priority,
      trigger: rule.trigger,
      config: rule.config,
      createdAt: rule.createdAt.toISOString(),
      updatedAt: rule.updatedAt.toISOString(),
    })),
  };
}

function previewResponse(preview: ProgramPreview): ProgramPreviewResponse {
  return { ...preview, explanations: [...preview.explanations] };
}

function validateScope(
  tenantId: string | undefined,
  ids: string[],
  currentRequestId: string,
): string {
  if (!tenantId || !isUuid(tenantId) || ids.some((id) => !isUuid(id))) {
    throw problem(
      422,
      'VALIDATION_FAILED',
      'Request validation failed',
      'A program scope identifier is invalid.',
      currentRequestId,
      [
        ...(!tenantId || !isUuid(tenantId) ? [{ path: 'X-Tenant-Id', code: 'INVALID_UUID' }] : []),
        ...ids
          .map((id, index) => ({ id, index }))
          .filter(({ id }) => !isUuid(id))
          .map(({ index }) => ({
            path: index === 0 ? 'programId' : 'versionId',
            code: 'INVALID_UUID',
          })),
      ],
    );
  }
  return tenantId;
}

function parsePublishedPrecondition(value: string | undefined, currentRequestId: string): number {
  if (value === undefined) {
    throw problem(
      428,
      'PROGRAM_VERSION_REQUIRED',
      'Published version required',
      'If-Match must contain the published program version observed by the client.',
      currentRequestId,
    );
  }
  const match = /^"published-(0|[1-9]\d*)"$/u.exec(value);
  const parsed = match?.[1] ? Number(match[1]) : Number.NaN;
  if (!Number.isSafeInteger(parsed)) {
    throw problem(
      422,
      'VALIDATION_FAILED',
      'Request validation failed',
      'If-Match must use the exact form "published-N".',
      currentRequestId,
      [{ path: 'If-Match', code: 'INVALID_VERSION' }],
    );
  }
  return parsed;
}

function parseDraftPrecondition(
  value: string | undefined,
  currentRequestId: string,
  required: boolean,
): number | undefined {
  if (value === undefined) {
    if (!required) return undefined;
    throw problem(
      428,
      'PROGRAM_VERSION_REQUIRED',
      'DRAFT revision required',
      'If-Draft-Match must contain the DRAFT revision observed during preview.',
      currentRequestId,
    );
  }
  const match = /^"draft-(0|[1-9]\d*)"$/u.exec(value);
  const parsed = match?.[1] ? Number(match[1]) : Number.NaN;
  if (!Number.isSafeInteger(parsed)) {
    throw problem(
      422,
      'VALIDATION_FAILED',
      'Request validation failed',
      'If-Draft-Match must use the exact form "draft-N".',
      currentRequestId,
      [{ path: 'If-Draft-Match', code: 'INVALID_VERSION' }],
    );
  }
  return parsed;
}

function draftEtag(updatedAt: Date): string {
  return `"draft-${updatedAt.getTime()}"`;
}

function publishedEtag(snapshots: readonly ProgramVersionSnapshot[]): string {
  const current = snapshots.find(({ version }) => version.status === 'PUBLISHED');
  return `"published-${current?.version.version ?? 0}"`;
}

function draftValidationProblem(error: unknown, body: unknown, currentRequestId: string): never {
  const hasExpirationPolicy =
    typeof body === 'object' && body !== null && 'expirationPolicy' in body;
  throw problem(
    422,
    hasExpirationPolicy ? 'PROGRAM_EXPIRATION_POLICY_INVALID' : 'VALIDATION_FAILED',
    'Request validation failed',
    hasExpirationPolicy
      ? 'The expiration policy must be NEVER or AFTER_DAYS with 1 to 36500 days.'
      : 'The DRAFT payload is invalid.',
    currentRequestId,
    asValidationErrors(error),
  );
}

function mapProgramError(error: unknown, currentRequestId: string): never {
  if (!(error instanceof ProgramError)) throw error;
  if (error.code === 'ONBOARDING_PUBLICATION_IN_PROGRESS') {
    throw problem(
      409,
      error.code,
      'Onboarding publication in progress',
      error.message,
      currentRequestId,
    );
  }
  if (error.code === 'PROGRAM_NOT_FOUND' || error.code === 'PROGRAM_VERSION_NOT_FOUND') {
    throw problem(
      404,
      error.code,
      'Program resource not found',
      'The program resource was not found in the authorized tenant.',
      currentRequestId,
    );
  }
  if (error.code === 'PROGRAM_VERSION_PRECONDITION_FAILED') {
    throw problem(412, error.code, 'Published version conflict', error.message, currentRequestId);
  }
  if (error.code === 'PROGRAM_ALREADY_EXISTS') {
    throw problem(
      409,
      error.code,
      'Active program already exists',
      error.message,
      currentRequestId,
    );
  }
  if (error.code === 'PROGRAM_VERSION_NOT_DRAFT') {
    throw problem(409, error.code, 'Program version is immutable', error.message, currentRequestId);
  }
  throw problem(422, error.code, 'Program operation rejected', error.message, currentRequestId);
}

@Injectable()
export class ProgramDependencies implements OnModuleDestroy {
  private readonly pool: Pool;
  readonly createProgram: CreateLoyaltyProgram;
  readonly getActiveProgram: GetActiveLoyaltyProgram;
  readonly listVersions: ListProgramVersions;
  readonly createDraft: CreateProgramDraft;
  readonly getVersion: GetProgramVersion;
  readonly updateDraft: UpdateProgramDraft;
  readonly updateDraftConfiguration: UpdateProgramDraftConfiguration;
  readonly replaceRules: ReplaceProgramRules;
  readonly previewDraft: PreviewProgramDraft;
  readonly publishDraft: PublishProgramDraft;

  constructor() {
    const environment = parseApiEnvironment(process.env);
    this.pool = new Pool({ connectionString: environment.DATABASE_URL });
    const dependencies = {
      repository: new PostgresProgramRepository(this.pool),
      newId: randomUUID,
      now: () => new Date(),
    };
    this.createProgram = new CreateLoyaltyProgram(dependencies);
    this.getActiveProgram = new GetActiveLoyaltyProgram(dependencies);
    this.listVersions = new ListProgramVersions(dependencies);
    this.createDraft = new CreateProgramDraft(dependencies);
    this.getVersion = new GetProgramVersion(dependencies);
    this.updateDraft = new UpdateProgramDraft(dependencies);
    this.updateDraftConfiguration = new UpdateProgramDraftConfiguration(dependencies);
    this.replaceRules = new ReplaceProgramRules(dependencies);
    this.previewDraft = new PreviewProgramDraft(dependencies);
    this.publishDraft = new PublishProgramDraft(dependencies);
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}

@Controller('business/programs')
export class ProgramsController {
  constructor(
    @Inject(ProgramDependencies) private readonly dependencies: ProgramDependencies,
    @Inject(StaffAuthorization) private readonly authorization: StaffAuthorization,
  ) {}

  private async authorize(
    identity: AuthenticatedIdentity,
    tenantId: string,
    sensitive: boolean,
  ): Promise<void> {
    await this.authorization.authorize(identity, tenantId, 'programs.publish', { sensitive });
  }

  private map(error: unknown, currentRequestId: string): never {
    if (error instanceof StaffAccessError || error instanceof AuthenticationError)
      return mapAccessError(error, currentRequestId);
    return mapProgramError(error, currentRequestId);
  }

  @Post()
  async create(
    @Headers('x-tenant-id') tenantIdHeader: string | undefined,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<LoyaltyProgramResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = validateScope(tenantIdHeader, [], currentRequestId);
    let payload;
    try {
      payload = parseCreateLoyaltyProgramRequest(body);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'The program payload is invalid.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    try {
      await this.authorize(identity, tenantId, true);
      const result = await this.dependencies.createProgram.execute({ tenantId, ...payload });
      reply.header('ETag', '"published-0"');
      return programResponse(result);
    } catch (error) {
      return this.map(error, currentRequestId);
    }
  }

  @Get()
  async getActive(
    @Headers('x-tenant-id') tenantIdHeader: string | undefined,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<LoyaltyProgramResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = validateScope(tenantIdHeader, [], currentRequestId);
    try {
      await this.authorize(identity, tenantId, false);
      const result = await this.dependencies.getActiveProgram.execute(tenantId);
      const versions = await this.dependencies.listVersions.execute(tenantId, result.id);
      reply.header('ETag', publishedEtag(versions));
      return programResponse(result);
    } catch (error) {
      return this.map(error, currentRequestId);
    }
  }

  @Get(':programId/versions')
  async list(
    @Headers('x-tenant-id') tenantIdHeader: string | undefined,
    @Param('programId') programId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<ProgramVersionListResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = validateScope(tenantIdHeader, [programId], currentRequestId);
    try {
      await this.authorize(identity, tenantId, false);
      const versions = await this.dependencies.listVersions.execute(tenantId, programId);
      reply.header('ETag', publishedEtag(versions));
      return { items: versions.map(versionResponse) };
    } catch (error) {
      return this.map(error, currentRequestId);
    }
  }

  @Post(':programId/versions')
  async createDraft(
    @Headers('x-tenant-id') tenantIdHeader: string | undefined,
    @Param('programId') programId: string,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<ProgramVersionResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = validateScope(tenantIdHeader, [programId], currentRequestId);
    let payload;
    try {
      payload = parseCreateProgramDraftRequest(body);
    } catch (error) {
      return draftValidationProblem(error, body, currentRequestId);
    }
    try {
      await this.authorize(identity, tenantId, true);
      return versionResponse(
        await this.dependencies.createDraft.execute({
          tenantId,
          programId,
          mode: payload.mode,
          timezone: payload.timezone,
          effectiveFrom: new Date(payload.effectiveFrom),
          expiresAfterDays:
            payload.expirationPolicy?.kind === 'AFTER_DAYS' ? payload.expirationPolicy.days : null,
        }),
      );
    } catch (error) {
      return this.map(error, currentRequestId);
    }
  }

  @Get(':programId/versions/:versionId')
  async getVersion(
    @Headers('x-tenant-id') tenantIdHeader: string | undefined,
    @Param('programId') programId: string,
    @Param('versionId') versionId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<ProgramVersionResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = validateScope(tenantIdHeader, [programId, versionId], currentRequestId);
    try {
      await this.authorize(identity, tenantId, false);
      return versionResponse(
        await this.dependencies.getVersion.execute(tenantId, programId, versionId),
      );
    } catch (error) {
      return this.map(error, currentRequestId);
    }
  }

  @Patch(':programId/versions/:versionId')
  async updateDraft(
    @Headers('x-tenant-id') tenantIdHeader: string | undefined,
    @Param('programId') programId: string,
    @Param('versionId') versionId: string,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<ProgramVersionResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = validateScope(tenantIdHeader, [programId, versionId], currentRequestId);
    let payload;
    try {
      payload = parseUpdateProgramDraftRequest(body);
    } catch (error) {
      return draftValidationProblem(error, body, currentRequestId);
    }
    try {
      await this.authorize(identity, tenantId, true);
      return versionResponse(
        await this.dependencies.updateDraft.execute({
          tenantId,
          programId,
          versionId,
          ...payload,
          effectiveFrom: payload.effectiveFrom ? new Date(payload.effectiveFrom) : undefined,
          expiresAfterDays:
            payload.expirationPolicy === undefined
              ? undefined
              : payload.expirationPolicy.kind === 'AFTER_DAYS'
                ? payload.expirationPolicy.days
                : null,
        }),
      );
    } catch (error) {
      return this.map(error, currentRequestId);
    }
  }

  @Put(':programId/versions/:versionId/rules')
  async replaceRules(
    @Headers('x-tenant-id') tenantIdHeader: string | undefined,
    @Param('programId') programId: string,
    @Param('versionId') versionId: string,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<ProgramVersionResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = validateScope(tenantIdHeader, [programId, versionId], currentRequestId);
    let payload;
    try {
      payload = parseReplaceProgramRulesRequest(body);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'The earning rules are invalid.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    try {
      await this.authorize(identity, tenantId, true);
      return versionResponse(
        await this.dependencies.replaceRules.execute({
          tenantId,
          programId,
          versionId,
          ...payload,
        }),
      );
    } catch (error) {
      return this.map(error, currentRequestId);
    }
  }

  @Put(':programId/versions/:versionId/configuration')
  async updateDraftConfiguration(
    @Headers('x-tenant-id') tenantIdHeader: string | undefined,
    @Param('programId') programId: string,
    @Param('versionId') versionId: string,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<ProgramVersionResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = validateScope(tenantIdHeader, [programId, versionId], currentRequestId);
    let payload;
    try {
      payload = parseUpdateProgramDraftConfigurationRequest(body);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'The ProgramVersion configuration and earning rules are invalid.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    try {
      await this.authorize(identity, tenantId, true);
      return versionResponse(
        await this.dependencies.updateDraftConfiguration.execute({
          tenantId,
          programId,
          versionId,
          mode: payload.mode,
          timezone: payload.timezone,
          effectiveFrom: new Date(payload.effectiveFrom),
          expiresAfterDays:
            payload.expirationPolicy === undefined
              ? undefined
              : payload.expirationPolicy.kind === 'AFTER_DAYS'
                ? payload.expirationPolicy.days
                : null,
          rules: payload.rules,
        }),
      );
    } catch (error) {
      return this.map(error, currentRequestId);
    }
  }

  @Post(':programId/versions/:versionId/preview')
  @HttpCode(200)
  async preview(
    @Headers('x-tenant-id') tenantIdHeader: string | undefined,
    @Param('programId') programId: string,
    @Param('versionId') versionId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<ProgramPreviewResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = validateScope(tenantIdHeader, [programId, versionId], currentRequestId);
    try {
      await this.authorize(identity, tenantId, false);
      const result = await this.dependencies.previewDraft.execute(tenantId, programId, versionId);
      reply.header('ETag', draftEtag(result.draftUpdatedAt));
      return previewResponse(result);
    } catch (error) {
      return this.map(error, currentRequestId);
    }
  }

  @Post(':programId/versions/:versionId/publication')
  @HttpCode(200)
  async publish(
    @Headers('x-tenant-id') tenantIdHeader: string | undefined,
    @Param('programId') programId: string,
    @Param('versionId') versionId: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Headers('if-draft-match') ifDraftMatch: string | undefined,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<ProgramVersionResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = validateScope(tenantIdHeader, [programId, versionId], currentRequestId);
    const expectedPublishedVersion = parsePublishedPrecondition(ifMatch, currentRequestId);
    const expectedDraftUpdatedAt = parseDraftPrecondition(ifDraftMatch, currentRequestId, false);
    try {
      await this.authorize(identity, tenantId, true);
      const result = await this.dependencies.publishDraft.execute({
        tenantId,
        programId,
        versionId,
        expectedPublishedVersion,
        expectedDraftUpdatedAt,
      });
      reply.header('ETag', `"published-${result.version.version}"`);
      return versionResponse(result);
    } catch (error) {
      return this.map(error, currentRequestId);
    }
  }

  @Post(':programId/versions/:versionId/engagement-publication')
  @HttpCode(200)
  async publishEngagementDraft(
    @Headers('x-tenant-id') tenantIdHeader: string | undefined,
    @Param('programId') programId: string,
    @Param('versionId') versionId: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Headers('if-draft-match') ifDraftMatch: string | undefined,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<ProgramVersionResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = validateScope(tenantIdHeader, [programId, versionId], currentRequestId);
    const expectedPublishedVersion = parsePublishedPrecondition(ifMatch, currentRequestId);
    const expectedDraftUpdatedAt = parseDraftPrecondition(ifDraftMatch, currentRequestId, true);
    try {
      await this.authorize(identity, tenantId, true);
      const result = await this.dependencies.publishDraft.execute({
        tenantId,
        programId,
        versionId,
        expectedPublishedVersion,
        expectedDraftUpdatedAt,
      });
      reply.header('ETag', `"published-${result.version.version}"`);
      return versionResponse(result);
    } catch (error) {
      return this.map(error, currentRequestId);
    }
  }
}
