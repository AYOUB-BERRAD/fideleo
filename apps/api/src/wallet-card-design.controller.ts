import { parseApiEnvironment } from '@fideleo/config';
import {
  parseWalletCardDesignRequest,
  walletCardLogoMaximumBytes,
  walletCardLogoMaximumSide,
  type WalletCardDesign,
  type WalletCardDesignResponse,
} from '@fideleo/contracts';
import { PostgresWalletCardDesignRepository, type StoredWalletCardDesign } from '@fideleo/database';
import { StaffAccessError } from '@fideleo/domain';
import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  Inject,
  Injectable,
  type OnModuleDestroy,
  Param,
  Put,
  Res,
  StreamableFile,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import type { Pool } from 'pg';
import { apiPool } from './database-pool';
import {
  AuthenticationError,
  CurrentIdentity,
  PublicRoute,
  RequireSessionAudience,
  type AuthenticatedIdentity,
} from './authentication';
import { asValidationErrors, isUuid, problem, requestId } from './problem';
import { mapAccessError, StaffAuthorization } from './staff-authorization';
import { isUsableLogo, parseWalletCardImageName, renderWalletCardImage } from './wallet-card-image';

export interface WalletCardDesignOperations {
  find(tenantId: string): Promise<StoredWalletCardDesign | null>;
  save(input: {
    tenantId: string;
    design: WalletCardDesign;
    logoPng: Buffer | null | undefined;
    staffMembershipId: string;
  }): Promise<StoredWalletCardDesign | null>;
}

/** Apparence de la carte Wallet du commerce (FID-114, ADR-026). */
@Injectable()
export class WalletCardDesignDependencies implements WalletCardDesignOperations, OnModuleDestroy {
  private readonly pool: Pool;
  private readonly repository: PostgresWalletCardDesignRepository;

  constructor() {
    this.pool = apiPool(parseApiEnvironment(process.env));
    this.repository = new PostgresWalletCardDesignRepository(this.pool);
  }

  find(tenantId: string) {
    return this.repository.find(tenantId);
  }

  save(input: Parameters<WalletCardDesignOperations['save']>[0]) {
    return this.repository.save({ ...input, now: new Date() });
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}

function response(tenantId: string, stored: StoredWalletCardDesign): WalletCardDesignResponse {
  return {
    tenantId,
    merchantName: stored.merchantName,
    version: stored.version,
    design: stored.design,
    logoPngBase64: stored.logoPng?.toString('base64') ?? null,
    updatedAt: stored.updatedAt?.toISOString() ?? null,
  };
}

function notFound(currentRequestId: string): never {
  throw problem(
    404,
    'TENANT_NOT_FOUND',
    'Tenant not found',
    'Tenant was not found.',
    currentRequestId,
  );
}

@Controller('tenants/:tenantId/wallet-card-design')
@RequireSessionAudience('staff')
export class WalletCardDesignController {
  constructor(
    @Inject(WalletCardDesignDependencies) private readonly designs: WalletCardDesignOperations,
    @Inject(StaffAuthorization) private readonly authorization: StaffAuthorization,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async get(
    @Param('tenantId') tenantId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<WalletCardDesignResponse> {
    const currentRequestId = requestId(requestIdHeader);
    if (!isUuid(tenantId)) this.invalid(currentRequestId, 'The tenant identifier is invalid.');
    await this.authorize(identity, tenantId, currentRequestId);
    const stored = await this.designs.find(tenantId);
    return stored ? response(tenantId, stored) : notFound(currentRequestId);
  }

  @Put()
  @Header('Cache-Control', 'no-store')
  async update(
    @Param('tenantId') tenantId: string,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<WalletCardDesignResponse> {
    const currentRequestId = requestId(requestIdHeader);
    if (!isUuid(tenantId)) this.invalid(currentRequestId, 'The tenant identifier is invalid.');
    let request;
    try {
      request = parseWalletCardDesignRequest(body);
    } catch (error) {
      this.invalid(currentRequestId, 'The card design is invalid.', error);
    }
    const { logoPngBase64, ...design } = request;
    const logoPng =
      typeof logoPngBase64 === 'string' ? Buffer.from(logoPngBase64, 'base64') : logoPngBase64;
    if (
      logoPng &&
      (logoPng.length > walletCardLogoMaximumBytes ||
        !isUsableLogo(logoPng, walletCardLogoMaximumSide))
    )
      this.invalid(currentRequestId, 'The logo must be a PNG of at most 300 KB and 1024 pixels.');
    const staffMembershipId = await this.authorize(identity, tenantId, currentRequestId);
    const stored = await this.designs.save({ tenantId, design, logoPng, staffMembershipId });
    return stored ? response(tenantId, stored) : notFound(currentRequestId);
  }

  /** Propriétaire et managers de tous les magasins : la carte est commune au commerce. */
  private async authorize(
    identity: AuthenticatedIdentity,
    tenantId: string,
    currentRequestId: string,
  ): Promise<string> {
    try {
      const context = await this.authorization.authorize(identity, tenantId, 'stores.manage');
      return context.access.membership.id;
    } catch (error) {
      if (error instanceof StaffAccessError || error instanceof AuthenticationError)
        return mapAccessError(error, currentRequestId);
      throw error;
    }
  }

  private invalid(currentRequestId: string, detail: string, error?: unknown): never {
    throw problem(
      422,
      'VALIDATION_FAILED',
      'Request validation failed',
      detail,
      currentRequestId,
      error === undefined ? undefined : asValidationErrors(error),
    );
  }
}

const maximumCachedImages = 400;

/**
 * Images publiques de la carte, lues par Apple, Google et Passinstance. Elles ne montrent que le nom,
 * le logo, les couleurs et un nombre de tampons : aucune donnée de client.
 */
@Controller('public/wallet-card-images')
@PublicRoute()
export class PublicWalletCardImagesController {
  private readonly cache = new Map<string, Buffer>();

  constructor(
    @Inject(WalletCardDesignDependencies) private readonly designs: WalletCardDesignOperations,
  ) {}

  @Get(':tenantId/:version/:file')
  async image(
    @Param('tenantId') tenantId: string,
    @Param('version') version: string,
    @Param('file') file: string,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<StreamableFile> {
    const currentRequestId = requestId(requestIdHeader);
    const image = file.endsWith('.png') ? parseWalletCardImageName(file.slice(0, -4)) : null;
    if (!isUuid(tenantId) || !/^\d{1,9}$/u.test(version) || !image)
      return this.missing(currentRequestId);
    const key = `${tenantId.toLowerCase()}/${Number(version)}/${file}`;
    let bytes = this.cache.get(key);
    let current = bytes !== undefined;
    if (!bytes) {
      const stored = await this.designs.find(tenantId);
      if (!stored) return this.missing(currentRequestId);
      bytes = renderWalletCardImage(stored, image);
      // Une ancienne adresse montre l'apparence actuelle, sans être gardée longtemps.
      current = stored.version === Number(version) && stored.version > 0;
      if (current) this.remember(key, bytes);
    }
    void reply.header('Content-Type', 'image/png');
    void reply.header('X-Content-Type-Options', 'nosniff');
    void reply.header(
      'Cache-Control',
      current ? 'public, max-age=31536000, immutable' : 'public, max-age=300',
    );
    return new StreamableFile(bytes, { type: 'image/png', length: bytes.length });
  }

  private remember(key: string, bytes: Buffer): void {
    const oldest = this.cache.keys().next().value;
    if (this.cache.size >= maximumCachedImages && oldest !== undefined) this.cache.delete(oldest);
    this.cache.set(key, bytes);
  }

  private missing(currentRequestId: string): never {
    throw problem(
      404,
      'WALLET_CARD_IMAGE_NOT_FOUND',
      'Card image not found',
      'This card image does not exist.',
      currentRequestId,
    );
  }
}
