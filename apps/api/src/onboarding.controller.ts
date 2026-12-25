import { createHash, randomUUID } from 'node:crypto';
import { parseApiEnvironment } from '@fideleo/config';
import {
  parsePublishMerchantOnboardingRequest,
  parseUpdateMerchantOnboardingRequest,
  type MerchantOnboardingResponse,
  type OnboardingReadinessResponse,
} from '@fideleo/contracts';
import {
  MerchantOnboardingError,
  PostgresMerchantOnboardingRepository,
  type MerchantOnboarding,
} from '@fideleo/database';
import { ProgramError, RewardError, StaffAccessError, StoreError } from '@fideleo/domain';
import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Injectable,
  type OnModuleDestroy,
  Param,
  Patch,
  Post,
  Res,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import type { Pool } from 'pg';
import { apiPool } from './database-pool';
import { AuthenticationError, CurrentIdentity, type AuthenticatedIdentity } from './authentication';
import { ProgramDependencies } from './programs.controller';
import { asValidationErrors, isUuid, problem, requestId } from './problem';
import { RewardDependencies } from './rewards.controller';
import { mapAccessError, StaffAuthorization } from './staff-authorization';
import { StoreDependencies } from './stores.controller';

function response(value: MerchantOnboarding): MerchantOnboardingResponse {
  return {
    id: value.id,
    tenantId: value.tenantId,
    status: value.status,
    currentStep: value.currentStep,
    publicationStep: value.publicationStep,
    version: value.version.toString(),
    draft: value.draft,
    resources: {
      storeId: value.storeId,
      programId: value.programId,
      programVersionId: value.programVersionId,
      rewardId: value.rewardId,
      rewardVersionId: value.rewardVersionId,
    },
    startedAt: value.startedAt.toISOString(),
    updatedAt: value.updatedAt.toISOString(),
    completedAt: value.completedAt?.toISOString() ?? null,
  };
}

function version(value: string | undefined, currentRequestId: string): bigint {
  const match = /^"([1-9]\d*)"$/u.exec(value ?? '');
  if (!match?.[1]) {
    throw problem(
      value === undefined ? 428 : 422,
      value === undefined ? 'ONBOARDING_VERSION_REQUIRED' : 'VALIDATION_FAILED',
      'Onboarding version required',
      'If-Match must contain the current quoted onboarding version.',
      currentRequestId,
    );
  }
  return BigInt(match[1]);
}

function scope(tenantId: string | undefined, onboardingId: string | undefined, request: string) {
  if (!tenantId || !isUuid(tenantId) || (onboardingId !== undefined && !isUuid(onboardingId))) {
    throw problem(
      422,
      'VALIDATION_FAILED',
      'Request validation failed',
      'The onboarding scope is invalid.',
      request,
    );
  }
  return tenantId;
}

export function merchantOnboardingPublicationSnapshotHash(value: MerchantOnboarding): string {
  const program = value.draft.program;
  const reward = value.draft.reward;
  if (
    !value.storeId ||
    !value.programId ||
    !value.programVersionId ||
    !value.rewardId ||
    !value.rewardVersionId ||
    !program ||
    !reward
  )
    throw new MerchantOnboardingError(
      'ONBOARDING_RESOURCE_CONFLICT',
      'Onboarding resources are incomplete.',
    );
  const canonical = {
    storeId: value.storeId,
    programId: value.programId,
    programVersionId: value.programVersionId,
    rewardId: value.rewardId,
    rewardVersionId: value.rewardVersionId,
    program: {
      mode: program.mode,
      timezone: program.timezone,
      ...(program.mode === 'POINTS' ? { pointsPerActivity: program.pointsPerActivity } : {}),
    },
    reward: {
      name: reward.name,
      description: reward.description,
      costUnits: reward.costUnits,
      conditions: reward.conditions,
      stock: reward.stock,
    },
  };
  return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}

function mapError(error: unknown, currentRequestId: string): never {
  if (error instanceof StaffAccessError || error instanceof AuthenticationError)
    return mapAccessError(error, currentRequestId);
  if (error instanceof MerchantOnboardingError) {
    const status =
      error.code === 'ONBOARDING_NOT_FOUND'
        ? 404
        : error.code === 'ONBOARDING_VERSION_CONFLICT' ||
            error.code === 'ONBOARDING_PUBLICATION_CONFLICT'
          ? 412
          : 409;
    throw problem(
      status,
      error.code,
      'Onboarding operation rejected',
      error.message,
      currentRequestId,
    );
  }
  if (
    error instanceof StoreError ||
    error instanceof ProgramError ||
    error instanceof RewardError
  ) {
    const status = error.code.includes('NOT_FOUND')
      ? 404
      : error.code.includes('PRECONDITION') || error.code.includes('VERSION_CONFLICT')
        ? 412
        : error.code.includes('INVALID')
          ? 422
          : 409;
    const code = error.code === 'STORE_TENANT_MISMATCH' ? 'STORE_NOT_FOUND' : error.code;
    throw problem(status, code, 'Onboarding resource rejected', error.message, currentRequestId);
  }
  throw error;
}

@Injectable()
export class OnboardingDependencies implements OnModuleDestroy {
  private readonly pool: Pool;
  readonly repository: PostgresMerchantOnboardingRepository;

  constructor(
    @Inject(StoreDependencies) readonly stores: StoreDependencies,
    @Inject(ProgramDependencies) readonly programs: ProgramDependencies,
    @Inject(RewardDependencies) readonly rewards: RewardDependencies,
  ) {
    this.pool = apiPool(parseApiEnvironment(process.env));
    this.repository = new PostgresMerchantOnboardingRepository(this.pool);
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }

  async ensureStore(
    onboarding: MerchantOnboarding,
    expectedVersion: bigint,
    actorRef: string,
    currentRequestId: string,
  ): Promise<MerchantOnboarding> {
    const draft = onboarding.draft.store;
    const brand = onboarding.draft.brand;
    if (!draft || !brand)
      throw new StoreError('STORE_INVALID', 'Store and brand drafts are required.');
    let current = onboarding;
    const storeId = current.storeId ?? randomUUID();
    if (!current.storeId) {
      current = await this.repository.linkResources({
        tenantId: current.tenantId,
        onboardingId: current.id,
        expectedVersion,
        kind: 'STORE',
        storeId,
        actorRef,
        requestId: currentRequestId,
        now: new Date(),
      });
    }
    try {
      const existing = await this.stores.getStore.execute(current.tenantId, storeId);
      if (
        existing.store.name !== draft.name ||
        existing.store.timezone !== draft.timezone ||
        JSON.stringify(existing.store.hours) !== JSON.stringify(draft.hours) ||
        JSON.stringify(existing.store.brandOverride) !== JSON.stringify(brand)
      ) {
        await this.stores.updateStore.execute(
          {
            tenantId: current.tenantId,
            storeId,
            expectedVersion: existing.store.version,
            name: draft.name,
            timezone: draft.timezone,
            hours: draft.hours,
            brandConfiguration: brand,
          },
          { actorRef, requestId: currentRequestId },
        );
      }
    } catch (error) {
      if (!(error instanceof StoreError) || error.code !== 'STORE_NOT_FOUND') throw error;
      await this.stores.createStore.execute(
        { id: storeId, tenantId: current.tenantId, ...draft, brandConfiguration: brand },
        { actorRef, requestId: currentRequestId },
      );
    }
    return current;
  }

  async ensureProgram(
    onboarding: MerchantOnboarding,
    expectedVersion: bigint,
    currentRequestId: string,
    actorRef: string,
  ): Promise<MerchantOnboarding> {
    const draft = onboarding.draft.program;
    if (!draft) throw new ProgramError('PROGRAM_RULE_INVALID', 'Program draft is required.');
    let current = onboarding;
    let programId = current.programId;
    let programVersionId = current.programVersionId;
    if (!programId || !programVersionId) {
      let existingProgram = null;
      try {
        existingProgram = await this.programs.getActiveProgram.execute(current.tenantId);
      } catch (error) {
        if (!(error instanceof ProgramError) || error.code !== 'PROGRAM_NOT_FOUND') throw error;
      }
      programId = existingProgram?.id ?? randomUUID();
      if (existingProgram) {
        const snapshots = await this.programs.listVersions.execute(current.tenantId, programId);
        programVersionId =
          snapshots.find(({ version: value }) => value.status === 'DRAFT')?.version.id ??
          randomUUID();
      } else programVersionId = randomUUID();
      current = await this.repository.linkResources({
        tenantId: current.tenantId,
        onboardingId: current.id,
        expectedVersion,
        kind: 'PROGRAM',
        programId,
        programVersionId,
        actorRef,
        requestId: currentRequestId,
        now: new Date(),
      });
    }
    let programExists = true;
    try {
      const active = await this.programs.getActiveProgram.execute(current.tenantId);
      if (active.id !== programId)
        throw new MerchantOnboardingError(
          'ONBOARDING_RESOURCE_CONFLICT',
          'Another active program exists.',
        );
    } catch (error) {
      if (!(error instanceof ProgramError) || error.code !== 'PROGRAM_NOT_FOUND') throw error;
      programExists = false;
    }
    if (!programExists) {
      await this.programs.createProgram.execute({
        id: programId,
        tenantId: current.tenantId,
        name: 'Programme fidélité',
      });
    }
    let snapshot;
    try {
      snapshot = await this.programs.getVersion.execute(
        current.tenantId,
        programId,
        programVersionId,
      );
    } catch (error) {
      if (!(error instanceof ProgramError) || error.code !== 'PROGRAM_VERSION_NOT_FOUND')
        throw error;
      snapshot = await this.programs.createDraft.execute({
        id: programVersionId,
        tenantId: current.tenantId,
        programId,
        mode: draft.mode,
        timezone: draft.timezone,
        effectiveFrom: current.startedAt,
        expiresAfterDays: null,
      });
    }
    if (snapshot.version.status !== 'DRAFT') {
      if (snapshot.version.status === 'PUBLISHED' && current.publicationStep !== 'NONE')
        return current;
      throw new MerchantOnboardingError(
        'ONBOARDING_PUBLICATION_CONFLICT',
        'Program draft is no longer editable.',
      );
    }
    await this.programs.updateDraft.execute({
      tenantId: current.tenantId,
      programId,
      versionId: programVersionId,
      mode: draft.mode,
      timezone: draft.timezone,
      effectiveFrom: current.startedAt,
      expiresAfterDays: null,
    });
    await this.programs.replaceRules.execute({
      tenantId: current.tenantId,
      programId,
      versionId: programVersionId,
      rules: [
        {
          priority: 1,
          trigger: 'QUALIFYING_ACTIVITY',
          config:
            draft.mode === 'POINTS'
              ? { type: 'FIXED_POINTS', units: draft.pointsPerActivity! }
              : { type: 'FIXED_VISIT' },
        },
      ],
    });
    await this.programs.previewDraft.execute(current.tenantId, programId, programVersionId);
    return current;
  }

  async ensureReward(
    onboarding: MerchantOnboarding,
    expectedVersion: bigint,
    actorRef: string,
    currentRequestId: string,
  ): Promise<MerchantOnboarding> {
    const draft = onboarding.draft.reward;
    const program = onboarding.draft.program;
    if (
      !draft ||
      !program ||
      !onboarding.programId ||
      !onboarding.programVersionId ||
      !onboarding.storeId
    )
      throw new RewardError('REWARD_INVALID', 'Program, store and reward drafts are required.');
    let current = onboarding;
    if (!current.rewardId || !current.rewardVersionId) {
      try {
        current = await this.repository.linkResources({
          tenantId: current.tenantId,
          onboardingId: current.id,
          expectedVersion,
          kind: 'REWARD',
          rewardId: randomUUID(),
          rewardVersionId: randomUUID(),
          actorRef,
          requestId: currentRequestId,
          now: new Date(),
        });
      } catch (error) {
        if (
          !(error instanceof MerchantOnboardingError) ||
          error.code !== 'ONBOARDING_RESOURCE_CONFLICT'
        )
          throw error;
        const reserved = await this.repository.get(current.tenantId, current.id);
        if (
          !reserved?.rewardId ||
          !reserved.rewardVersionId ||
          reserved.publicationStep !== 'NONE' ||
          reserved.version !== expectedVersion + 1n ||
          reserved.storeId !== current.storeId ||
          reserved.programId !== current.programId ||
          reserved.programVersionId !== current.programVersionId ||
          JSON.stringify(reserved.draft) !== JSON.stringify(current.draft)
        )
          throw error;
        current = reserved;
      }
    }
    const rewardId = current.rewardId;
    const rewardVersionId = current.rewardVersionId;
    if (!rewardId || !rewardVersionId)
      throw new MerchantOnboardingError(
        'ONBOARDING_RESOURCE_CONFLICT',
        'Reward identifiers were not reserved.',
      );
    let snapshot = (
      await this.rewards.createOnboarding({
        tenantId: current.tenantId,
        actorRef,
        requestId: currentRequestId,
        idempotencyKey: `onboarding:${current.id}:reward-create`,
        rewardId,
        rewardVersionId,
        programId: current.programId!,
        programVersionId: current.programVersionId!,
        name: draft.name,
        unit: program.mode,
        description: draft.description,
        costUnits: BigInt(draft.costUnits),
        conditions: draft.conditions,
      })
    ).result;
    if (snapshot.reward.name !== draft.name)
      throw new MerchantOnboardingError(
        'ONBOARDING_RESOURCE_CONFLICT',
        'The durable reward name cannot be changed after creation.',
      );
    const rewardVersion = snapshot.versions.find((item) => item.id === rewardVersionId);
    if (!rewardVersion)
      throw new RewardError('REWARD_VERSION_NOT_FOUND', 'Reward draft was not found.');
    if (
      rewardVersion.status === 'DRAFT' &&
      (rewardVersion.description !== draft.description ||
        rewardVersion.costUnits !== BigInt(draft.costUnits) ||
        JSON.stringify(rewardVersion.conditions) !== JSON.stringify(draft.conditions))
    ) {
      snapshot = (
        await this.rewards.updateDraft({
          tenantId: current.tenantId,
          rewardId,
          versionId: rewardVersion.id,
          expectedRevision: rewardVersion.revision,
          idempotencyKey: `onboarding:${current.id}:reward-update:${rewardVersion.revision}`,
          actorRef,
          requestId: currentRequestId,
          description: draft.description,
          costUnits: BigInt(draft.costUnits),
          conditions: draft.conditions,
        })
      ).result;
    }
    const storeId = current.storeId;
    if (!storeId) throw new RewardError('REWARD_INVALID', 'Onboarding store is missing.');
    const stock = snapshot.stocks.find((item) => item.storeId === storeId);
    const desiredQuantity = draft.stock.mode === 'BOUNDED' ? BigInt(draft.stock.quantity) : null;
    if (!stock || stock.mode !== draft.stock.mode || stock.remainingQuantity !== desiredQuantity) {
      await this.rewards.updateStock({
        tenantId: current.tenantId,
        rewardId,
        storeId,
        expectedRevision: stock?.revision ?? 0n,
        idempotencyKey: `onboarding:${current.id}:reward-stock:${stock?.revision ?? 0n}`,
        actorRef,
        requestId: currentRequestId,
        mode: draft.stock.mode,
        remainingQuantity: desiredQuantity,
        reason: 'Configuration initiale onboarding',
      });
    }
    return current;
  }

  async readiness(value: MerchantOnboarding): Promise<OnboardingReadinessResponse> {
    const checks: OnboardingReadinessResponse['checks'] = [
      { code: 'TENANT_OPERATIONAL', status: 'PASS', detail: 'Enseigne active.' },
      { code: 'OWNER_AUTHORIZED', status: 'PASS', detail: 'Owner actif et autorisé.' },
    ];
    let storeOperational = false;
    if (value.storeId) {
      try {
        storeOperational =
          (await this.stores.getStore.execute(value.tenantId, value.storeId)).store.status ===
          'ACTIVE';
      } catch {
        storeOperational = false;
      }
    }
    checks.push({
      code: 'STORE_OPERATIONAL',
      status: storeOperational ? 'PASS' : 'FAIL',
      detail: storeOperational ? 'Premier magasin actif.' : 'Premier magasin manquant ou suspendu.',
    });
    let programValid = false;
    let previewValid = false;
    let rulesValid = false;
    let mode: 'POINTS' | 'VISITS' | null = null;
    if (value.programId && value.programVersionId) {
      try {
        const snapshot = await this.programs.getVersion.execute(
          value.tenantId,
          value.programId,
          value.programVersionId,
        );
        programValid =
          snapshot.version.status === 'DRAFT' || snapshot.version.status === 'PUBLISHED';
        rulesValid = snapshot.rules.length > 0;
        mode = snapshot.version.mode;
        if (snapshot.version.status === 'PUBLISHED') {
          // A published version has already passed PublishProgramDraft's server-side
          // validation. PreviewProgramDraft intentionally accepts drafts only.
          previewValid = true;
        } else {
          await this.programs.previewDraft.execute(
            value.tenantId,
            value.programId,
            value.programVersionId,
          );
          previewValid = true;
        }
      } catch {
        programValid = false;
        previewValid = false;
        rulesValid = false;
        mode = null;
      }
    }
    checks.push(
      {
        code: 'PROGRAM_DRAFT_VALID',
        status: programValid ? 'PASS' : 'FAIL',
        detail: programValid ? 'Programme valide.' : 'Programme brouillon incomplet.',
      },
      {
        code: 'PROGRAM_PREVIEW_VALID',
        status: previewValid ? 'PASS' : 'FAIL',
        detail: previewValid ? 'Preview serveur valide.' : 'Preview serveur indisponible.',
      },
      {
        code: 'PROGRAM_RULE_CONFIGURED',
        status: rulesValid ? 'PASS' : 'FAIL',
        detail: rulesValid ? 'Règle de gain configurée.' : 'Règle de gain manquante.',
      },
    );
    let rewardValid = false;
    let unitMatches = false;
    let stockValid = false;
    if (value.rewardId && value.rewardVersionId && value.storeId) {
      try {
        const snapshot = await this.rewards.getBusiness(value.tenantId, value.rewardId);
        const rewardVersion = snapshot.versions.find((item) => item.id === value.rewardVersionId);
        rewardValid = rewardVersion?.status === 'DRAFT' || rewardVersion?.status === 'PUBLISHED';
        unitMatches = rewardVersion?.unit === mode;
        stockValid = snapshot.stocks.some(
          (item) =>
            item.storeId === value.storeId &&
            (item.mode === 'UNLIMITED' || (item.remainingQuantity ?? 0n) > 0n),
        );
      } catch {
        rewardValid = false;
        unitMatches = false;
        stockValid = false;
      }
    }
    checks.push(
      {
        code: 'REWARD_DRAFT_VALID',
        status: rewardValid ? 'PASS' : 'FAIL',
        detail: rewardValid ? 'Premier avantage valide.' : 'Premier avantage incomplet.',
      },
      {
        code: 'REWARD_UNIT_MATCHES',
        status: unitMatches ? 'PASS' : 'FAIL',
        detail: unitMatches ? 'Unité cohérente.' : 'Unité incohérente avec le programme.',
      },
      {
        code: 'REWARD_STOCK_CONFIGURED',
        status: stockValid ? 'PASS' : 'FAIL',
        detail: stockValid ? 'Stock configuré.' : 'Stock du premier magasin manquant.',
      },
    );
    return { ready: checks.every((check) => check.status === 'PASS'), checks };
  }

  private async assertFrozenResources(value: MerchantOnboarding): Promise<void> {
    if (
      !value.publicationSnapshotHash ||
      value.publicationSnapshotHash !== merchantOnboardingPublicationSnapshotHash(value) ||
      !value.programId ||
      !value.programVersionId ||
      !value.rewardId ||
      !value.rewardVersionId ||
      !value.storeId ||
      !value.draft.program ||
      !value.draft.reward
    )
      throw new MerchantOnboardingError(
        'ONBOARDING_PUBLICATION_CONFLICT',
        'The frozen onboarding snapshot is inconsistent.',
      );

    const program = await this.programs.getVersion.execute(
      value.tenantId,
      value.programId,
      value.programVersionId,
    );
    const expectedRule =
      value.draft.program.mode === 'POINTS'
        ? { type: 'FIXED_POINTS', units: value.draft.program.pointsPerActivity! }
        : { type: 'FIXED_VISIT' };
    if (
      !['DRAFT', 'PUBLISHED'].includes(program.version.status) ||
      program.version.mode !== value.draft.program.mode ||
      program.version.timezone !== value.draft.program.timezone ||
      program.rules.length !== 1 ||
      program.rules[0]?.priority !== 1 ||
      program.rules[0]?.trigger !== 'QUALIFYING_ACTIVITY' ||
      JSON.stringify(program.rules[0]?.config) !== JSON.stringify(expectedRule)
    )
      throw new MerchantOnboardingError(
        'ONBOARDING_PUBLICATION_CONFLICT',
        'The program no longer matches the frozen onboarding snapshot.',
      );

    const reward = await this.rewards.getBusiness(value.tenantId, value.rewardId);
    const target = reward.versions.find((item) => item.id === value.rewardVersionId);
    const stock = reward.stocks.find((item) => item.storeId === value.storeId);
    const expectedQuantity =
      value.draft.reward.stock.mode === 'BOUNDED'
        ? BigInt(value.draft.reward.stock.quantity)
        : null;
    if (
      reward.reward.programId !== value.programId ||
      reward.reward.name !== value.draft.reward.name ||
      !target ||
      !['DRAFT', 'PUBLISHED'].includes(target.status) ||
      target.unit !== value.draft.program.mode ||
      target.description !== value.draft.reward.description ||
      target.costUnits !== BigInt(value.draft.reward.costUnits) ||
      JSON.stringify(target.conditions) !== JSON.stringify(value.draft.reward.conditions) ||
      !stock ||
      stock.mode !== value.draft.reward.stock.mode ||
      stock.remainingQuantity !== expectedQuantity
    )
      throw new MerchantOnboardingError(
        'ONBOARDING_PUBLICATION_CONFLICT',
        'The reward no longer matches the frozen onboarding snapshot.',
      );
  }

  async publish(
    onboarding: MerchantOnboarding,
    expectedVersion: bigint,
    actorRef: string,
    currentRequestId: string,
  ): Promise<MerchantOnboarding> {
    if (onboarding.status === 'COMPLETED') return onboarding;
    let current = onboarding;
    if (current.publicationStep === 'NONE') {
      if (current.version !== expectedVersion)
        throw new MerchantOnboardingError(
          'ONBOARDING_VERSION_CONFLICT',
          'Onboarding version conflict.',
        );
      const preliminaryReadiness = await this.readiness(current);
      if (!preliminaryReadiness.ready)
        throw new MerchantOnboardingError('ONBOARDING_NOT_READY', 'Onboarding is not ready.');
      current = await this.repository.reservePublication({
        tenantId: current.tenantId,
        onboardingId: current.id,
        expectedVersion,
        snapshotHash: merchantOnboardingPublicationSnapshotHash(current),
        actorRef,
        requestId: currentRequestId,
        now: new Date(),
      });
    }

    if (
      !current.programId ||
      !current.programVersionId ||
      !current.rewardId ||
      !current.rewardVersionId
    )
      throw new MerchantOnboardingError(
        'ONBOARDING_PUBLICATION_CONFLICT',
        'Onboarding resources are incomplete.',
      );
    const programId = current.programId;
    const programVersionId = current.programVersionId;
    const rewardId = current.rewardId;
    const rewardVersionId = current.rewardVersionId;

    await this.assertFrozenResources(current);
    const readiness = await this.readiness(current);
    if (!readiness.ready)
      throw new MerchantOnboardingError(
        'ONBOARDING_PUBLICATION_CONFLICT',
        'Frozen onboarding resources are no longer ready.',
      );

    if (current.publicationStep === 'PUBLICATION_RESERVED') {
      const versions = await this.programs.listVersions.execute(current.tenantId, programId);
      const target = versions.find((item) => item.version.id === programVersionId);
      if (!target)
        throw new MerchantOnboardingError(
          'ONBOARDING_PUBLICATION_CONFLICT',
          'Program version is missing.',
        );
      if (target.version.status === 'DRAFT') {
        const published = versions.find((item) => item.version.status === 'PUBLISHED');
        await this.programs.publishDraft.execute({
          tenantId: current.tenantId,
          programId,
          versionId: programVersionId,
          expectedPublishedVersion: published?.version.version ?? 0,
        });
      } else if (target.version.status !== 'PUBLISHED') {
        throw new MerchantOnboardingError(
          'ONBOARDING_PUBLICATION_CONFLICT',
          'Unexpected published program version.',
        );
      }
      current = await this.repository.advancePublication({
        tenantId: current.tenantId,
        onboardingId: current.id,
        expectedVersion: current.version,
        from: 'PUBLICATION_RESERVED',
        to: 'PROGRAM_PUBLISHED',
        actorRef,
        requestId: currentRequestId,
        now: new Date(),
      });
    }
    if (current.publicationStep === 'PROGRAM_PUBLISHED') {
      await this.assertFrozenResources(current);
      const snapshot = await this.rewards.getBusiness(current.tenantId, rewardId);
      const target = snapshot.versions.find((item) => item.id === rewardVersionId);
      if (!target)
        throw new MerchantOnboardingError(
          'ONBOARDING_PUBLICATION_CONFLICT',
          'Reward version is missing.',
        );
      if (target.status === 'DRAFT') {
        const published = snapshot.versions.find((item) => item.status === 'PUBLISHED');
        await this.rewards.publish({
          tenantId: current.tenantId,
          rewardId,
          versionId: rewardVersionId,
          expectedPublishedVersion: published?.version ?? 0,
          idempotencyKey: `onboarding:${current.id}:reward-publish`,
          actorRef,
          requestId: currentRequestId,
        });
      } else if (target.status !== 'PUBLISHED')
        throw new MerchantOnboardingError(
          'ONBOARDING_PUBLICATION_CONFLICT',
          'Unexpected published reward version.',
        );
      current = await this.repository.advancePublication({
        tenantId: current.tenantId,
        onboardingId: current.id,
        expectedVersion: current.version,
        from: 'PROGRAM_PUBLISHED',
        to: 'REWARD_PUBLISHED',
        actorRef,
        requestId: currentRequestId,
        now: new Date(),
      });
    }
    if (current.publicationStep === 'REWARD_PUBLISHED') {
      await this.assertFrozenResources(current);
      current = await this.repository.advancePublication({
        tenantId: current.tenantId,
        onboardingId: current.id,
        expectedVersion: current.version,
        from: 'REWARD_PUBLISHED',
        to: 'COMPLETED',
        actorRef,
        requestId: currentRequestId,
        now: new Date(),
      });
    }
    return current;
  }
}

@Controller('business/onboarding')
export class MerchantOnboardingController {
  constructor(
    @Inject(OnboardingDependencies) private readonly dependencies: OnboardingDependencies,
    @Inject(StaffAuthorization) private readonly authorization: StaffAuthorization,
  ) {}

  private async owner(identity: AuthenticatedIdentity, tenantId: string, sensitive = false) {
    const staff = await this.authorization.authorizeTenantPermission(
      identity,
      tenantId,
      'tenant.manage',
      { sensitive },
    );
    if (staff.access.membership.role !== 'OWNER')
      throw new StaffAccessError('STAFF_ACCESS_DENIED', 'Owner access is required.');
    return staff;
  }

  private etag(reply: FastifyReply, value: MerchantOnboarding) {
    reply.header('ETag', `"${value.version}"`);
    return response(value);
  }

  @Get()
  async get(
    @Headers('x-tenant-id') tenantHeader: string | undefined,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('x-request-id') requestHeader?: string,
  ) {
    const currentRequestId = requestId(requestHeader);
    const tenantId = scope(tenantHeader, undefined, currentRequestId);
    try {
      await this.owner(identity, tenantId);
      const value = await this.dependencies.repository.get(tenantId);
      if (!value)
        throw new MerchantOnboardingError('ONBOARDING_NOT_FOUND', 'Onboarding was not found.');
      return this.etag(reply, value);
    } catch (error) {
      return mapError(error, currentRequestId);
    }
  }

  @Post()
  async start(
    @Headers('x-tenant-id') tenantHeader: string | undefined,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('x-request-id') requestHeader?: string,
  ) {
    const currentRequestId = requestId(requestHeader);
    const tenantId = scope(tenantHeader, undefined, currentRequestId);
    try {
      const staff = await this.owner(identity, tenantId, true);
      const value = await this.dependencies.repository.getOrCreate({
        tenantId,
        onboardingId: randomUUID(),
        actorRef: staff.actorRef,
        requestId: currentRequestId,
        now: new Date(),
      });
      return this.etag(reply, value);
    } catch (error) {
      return mapError(error, currentRequestId);
    }
  }

  @Patch(':onboardingId')
  async save(
    @Headers('x-tenant-id') tenantHeader: string | undefined,
    @Param('onboardingId') onboardingId: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('x-request-id') requestHeader?: string,
  ) {
    const currentRequestId = requestId(requestHeader);
    const tenantId = scope(tenantHeader, onboardingId, currentRequestId);
    const expectedVersion = version(ifMatch, currentRequestId);
    let payload;
    try {
      payload = parseUpdateMerchantOnboardingRequest(body);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'The onboarding draft is invalid.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    try {
      const staff = await this.owner(identity, tenantId, true);
      return this.etag(
        reply,
        await this.dependencies.repository.save({
          tenantId,
          onboardingId,
          expectedVersion,
          currentStep: payload.currentStep,
          draft: payload.draft,
          actorRef: staff.actorRef,
          requestId: currentRequestId,
          now: new Date(),
        }),
      );
    } catch (error) {
      return mapError(error, currentRequestId);
    }
  }

  private async resource(
    kind: 'STORE' | 'PROGRAM' | 'REWARD',
    tenantHeader: string | undefined,
    onboardingId: string,
    ifMatch: string | undefined,
    identity: AuthenticatedIdentity,
    reply: FastifyReply,
    requestHeader?: string,
  ) {
    const currentRequestId = requestId(requestHeader);
    const tenantId = scope(tenantHeader, onboardingId, currentRequestId);
    const expectedVersion = version(ifMatch, currentRequestId);
    try {
      const staff = await this.owner(identity, tenantId, true);
      const current = await this.dependencies.repository.get(tenantId, onboardingId);
      if (!current)
        throw new MerchantOnboardingError('ONBOARDING_NOT_FOUND', 'Onboarding was not found.');
      if (current.publicationStep !== 'NONE')
        throw new MerchantOnboardingError(
          'ONBOARDING_PUBLICATION_IN_PROGRESS',
          'Onboarding resources are frozen while publication is in progress.',
        );
      const value =
        kind === 'STORE'
          ? await this.dependencies.ensureStore(
              current,
              expectedVersion,
              staff.actorRef,
              currentRequestId,
            )
          : kind === 'PROGRAM'
            ? await this.dependencies.ensureProgram(
                current,
                expectedVersion,
                currentRequestId,
                staff.actorRef,
              )
            : await this.dependencies.ensureReward(
                current,
                expectedVersion,
                staff.actorRef,
                currentRequestId,
              );
      return this.etag(reply, value);
    } catch (error) {
      return mapError(error, currentRequestId);
    }
  }

  @Post(':onboardingId/store') store(
    @Headers('x-tenant-id') tenant: string | undefined,
    @Param('onboardingId') id: string,
    @Headers('if-match') match: string | undefined,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('x-request-id') request?: string,
  ) {
    return this.resource('STORE', tenant, id, match, identity, reply, request);
  }
  @Post(':onboardingId/program') program(
    @Headers('x-tenant-id') tenant: string | undefined,
    @Param('onboardingId') id: string,
    @Headers('if-match') match: string | undefined,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('x-request-id') request?: string,
  ) {
    return this.resource('PROGRAM', tenant, id, match, identity, reply, request);
  }
  @Post(':onboardingId/reward') reward(
    @Headers('x-tenant-id') tenant: string | undefined,
    @Param('onboardingId') id: string,
    @Headers('if-match') match: string | undefined,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('x-request-id') request?: string,
  ) {
    return this.resource('REWARD', tenant, id, match, identity, reply, request);
  }

  @Get(':onboardingId/readiness')
  async readiness(
    @Headers('x-tenant-id') tenantHeader: string | undefined,
    @Param('onboardingId') onboardingId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestHeader?: string,
  ) {
    const currentRequestId = requestId(requestHeader);
    const tenantId = scope(tenantHeader, onboardingId, currentRequestId);
    try {
      await this.owner(identity, tenantId);
      const current = await this.dependencies.repository.get(tenantId, onboardingId);
      if (!current)
        throw new MerchantOnboardingError('ONBOARDING_NOT_FOUND', 'Onboarding was not found.');
      return this.dependencies.readiness(current);
    } catch (error) {
      return mapError(error, currentRequestId);
    }
  }

  @Get(':onboardingId/preview')
  async preview(
    @Headers('x-tenant-id') tenantHeader: string | undefined,
    @Param('onboardingId') onboardingId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestHeader?: string,
  ) {
    const currentRequestId = requestId(requestHeader);
    const tenantId = scope(tenantHeader, onboardingId, currentRequestId);
    try {
      await this.owner(identity, tenantId);
      const current = await this.dependencies.repository.get(tenantId, onboardingId);
      if (!current?.programId || !current.programVersionId)
        throw new MerchantOnboardingError(
          'ONBOARDING_RESOURCE_CONFLICT',
          'Program draft is not linked.',
        );
      return await this.dependencies.programs.previewDraft.execute(
        tenantId,
        current.programId,
        current.programVersionId,
      );
    } catch (error) {
      return mapError(error, currentRequestId);
    }
  }

  @Post(':onboardingId/publication')
  async publish(
    @Headers('x-tenant-id') tenantHeader: string | undefined,
    @Param('onboardingId') onboardingId: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('x-request-id') requestHeader?: string,
  ) {
    const currentRequestId = requestId(requestHeader);
    const tenantId = scope(tenantHeader, onboardingId, currentRequestId);
    const expectedVersion = version(ifMatch, currentRequestId);
    try {
      parsePublishMerchantOnboardingRequest(body);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Explicit confirmation required',
        'Publication requires confirmed=true.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    try {
      const staff = await this.owner(identity, tenantId, true);
      const current = await this.dependencies.repository.get(tenantId, onboardingId);
      if (!current)
        throw new MerchantOnboardingError('ONBOARDING_NOT_FOUND', 'Onboarding was not found.');
      return this.etag(
        reply,
        await this.dependencies.publish(current, expectedVersion, staff.actorRef, currentRequestId),
      );
    } catch (error) {
      return mapError(error, currentRequestId);
    }
  }
}
