import {
  GetWalletMerchantMessages,
  GetWalletReminders,
  SendWalletMerchantMessage,
  UpdateWalletReminders,
  WalletMerchantMessageRefused,
  walletReminderPreviews,
} from '@fideleo/application';
import { parseApiEnvironment } from '@fideleo/config';
import {
  parseWalletMerchantMessageRequest,
  parseWalletReminderSettingsRequest,
  type WalletMerchantMessagesResponse,
  type WalletRemindersResponse,
} from '@fideleo/contracts';
import {
  PostgresWalletMerchantMessageRepository,
  PostgresWalletReminderSettingsRepository,
} from '@fideleo/database';
import {
  StaffAccessError,
  WalletReminderError,
  type WalletMerchantMessagesOverview,
  type WalletReminderOverview,
} from '@fideleo/domain';
import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Inject,
  Injectable,
  type OnModuleDestroy,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { apiPool } from './database-pool';
import {
  AuthenticationError,
  CurrentIdentity,
  RequireSessionAudience,
  type AuthenticatedIdentity,
} from './authentication';
import { asValidationErrors, isUuid, problem, requestId } from './problem';
import { mapAccessError, StaffAuthorization } from './staff-authorization';

/** Relances Wallet automatiques du commerce (FID-88, ADR-020). */
@Injectable()
export class WalletRemindersDependencies implements OnModuleDestroy {
  private readonly pool: Pool;
  readonly getReminders: GetWalletReminders;
  readonly updateReminders: UpdateWalletReminders;
  readonly getMessages: GetWalletMerchantMessages;
  readonly sendMessage: SendWalletMerchantMessage;

  constructor() {
    const environment = parseApiEnvironment(process.env);
    this.pool = apiPool(environment);
    const repository = new PostgresWalletReminderSettingsRepository(this.pool);
    const now = () => new Date();
    this.getReminders = new GetWalletReminders({ repository, now });
    this.updateReminders = new UpdateWalletReminders({ repository, now });
    const messages = new PostgresWalletMerchantMessageRepository(this.pool);
    this.getMessages = new GetWalletMerchantMessages({ repository: messages, now });
    this.sendMessage = new SendWalletMerchantMessage({
      repository: messages,
      now,
      newId: randomUUID,
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}

function response(tenantId: string, overview: WalletReminderOverview): WalletRemindersResponse {
  const previews = walletReminderPreviews(overview.merchantName || 'votre commerce');
  const birthday = previews.find(({ kind }) => kind === 'BIRTHDAY')!;
  return {
    tenantId,
    settings: overview.settings,
    // Contrat v1 : les trois relances de l'étape 1 restent dans previews, l'anniversaire à part.
    previews: previews.flatMap(({ kind, message }) =>
      kind === 'BIRTHDAY' ? [] : [{ kind, header: message.header, body: message.body }],
    ),
    birthdayPreview: { header: birthday.message.header, body: birthday.message.body },
    sentLast30Days: overview.sentLast30Days,
  };
}

@Controller('tenants/:tenantId/wallet-reminders')
@RequireSessionAudience('staff')
export class WalletRemindersController {
  constructor(
    @Inject(WalletRemindersDependencies) private readonly dependencies: WalletRemindersDependencies,
    @Inject(StaffAuthorization) private readonly authorization: StaffAuthorization,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async get(
    @Param('tenantId') tenantId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<WalletRemindersResponse> {
    const currentRequestId = requestId(requestIdHeader);
    if (!isUuid(tenantId))
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'tenantId must be a UUID.',
        currentRequestId,
      );
    try {
      // Réglage du commerce entier : réservé aux accès « tous magasins ».
      await this.authorization.authorize(identity, tenantId, 'reminders.manage');
      return response(tenantId, await this.dependencies.getReminders.execute(tenantId));
    } catch (error) {
      if (error instanceof StaffAccessError || error instanceof AuthenticationError)
        return mapAccessError(error, currentRequestId);
      throw error;
    }
  }

  @Put()
  @Header('Cache-Control', 'no-store')
  async update(
    @Param('tenantId') tenantId: string,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<WalletRemindersResponse> {
    const currentRequestId = requestId(requestIdHeader);
    let settings;
    try {
      if (!isUuid(tenantId)) throw new Error('tenantId must be a UUID.');
      settings = parseWalletReminderSettingsRequest(body);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'The reminder settings are invalid.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    try {
      const context = await this.authorization.authorize(identity, tenantId, 'reminders.manage');
      // birthdayEnabled absent (clients de l'étape 1) : le réglage enregistré est conservé.
      const birthdayEnabled =
        settings.birthdayEnabled ??
        (await this.dependencies.getReminders.execute(tenantId)).settings.birthdayEnabled;
      const overview = await this.dependencies.updateReminders.execute({
        tenantId,
        staffMembershipId: context.access.membership.id,
        settings: { ...settings, birthdayEnabled },
      });
      return response(tenantId, overview);
    } catch (error) {
      if (error instanceof StaffAccessError || error instanceof AuthenticationError)
        return mapAccessError(error, currentRequestId);
      if (error instanceof WalletReminderError)
        throw problem(
          422,
          'VALIDATION_FAILED',
          'Request validation failed',
          error.message,
          currentRequestId,
        );
      throw error;
    }
  }
}

function messagesResponse(
  tenantId: string,
  overview: WalletMerchantMessagesOverview,
): WalletMerchantMessagesResponse {
  return {
    tenantId,
    audience: overview.audience,
    nextAllowedAt: overview.nextAllowedAt?.toISOString() ?? null,
    items: overview.recent.map((item) => ({
      id: item.id,
      header: item.header,
      body: item.body,
      createdAt: item.createdAt.toISOString(),
      recipients: item.recipients,
      delivered: item.delivered,
    })),
  };
}

/** Message du commerçant sur la carte Wallet (FID-89, ADR-021). */
@Controller('tenants/:tenantId/wallet-messages')
@RequireSessionAudience('staff')
export class WalletMerchantMessagesController {
  constructor(
    @Inject(WalletRemindersDependencies) private readonly dependencies: WalletRemindersDependencies,
    @Inject(StaffAuthorization) private readonly authorization: StaffAuthorization,
  ) {}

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

  @Get()
  @Header('Cache-Control', 'no-store')
  async get(
    @Param('tenantId') tenantId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<WalletMerchantMessagesResponse> {
    const currentRequestId = requestId(requestIdHeader);
    if (!isUuid(tenantId)) this.invalid(currentRequestId, 'The tenant identifier is invalid.');
    try {
      await this.authorization.authorize(identity, tenantId, 'reminders.manage');
      return messagesResponse(tenantId, await this.dependencies.getMessages.execute(tenantId));
    } catch (error) {
      if (error instanceof StaffAccessError || error instanceof AuthenticationError)
        return mapAccessError(error, currentRequestId);
      throw error;
    }
  }

  @Post()
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async send(
    @Param('tenantId') tenantId: string,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<WalletMerchantMessagesResponse> {
    const currentRequestId = requestId(requestIdHeader);
    if (!isUuid(tenantId)) this.invalid(currentRequestId, 'The tenant identifier is invalid.');
    let message;
    try {
      message = parseWalletMerchantMessageRequest(body);
    } catch (error) {
      this.invalid(currentRequestId, 'The message is invalid.', error);
    }
    try {
      const context = await this.authorization.authorize(identity, tenantId, 'reminders.manage');
      const overview = await this.dependencies.sendMessage.execute({
        tenantId,
        staffMembershipId: context.access.membership.id,
        ...message,
      });
      return messagesResponse(tenantId, overview);
    } catch (error) {
      if (error instanceof StaffAccessError || error instanceof AuthenticationError)
        return mapAccessError(error, currentRequestId);
      if (error instanceof WalletReminderError) this.invalid(currentRequestId, error.message);
      if (error instanceof WalletMerchantMessageRefused)
        throw problem(
          409,
          error.code,
          error.code === 'WALLET_MESSAGE_TOO_SOON'
            ? 'Weekly message already sent'
            : 'No customer can receive this message',
          error.code === 'WALLET_MESSAGE_TOO_SOON'
            ? `One merchant message per 7 days; next possible at ${error.nextAllowedAt?.toISOString() ?? 'a later date'}.`
            : 'No active Google Wallet card has a granted WALLET consent.',
          currentRequestId,
        );
      throw error;
    }
  }
}
