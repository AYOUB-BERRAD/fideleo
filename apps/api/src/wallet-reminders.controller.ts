import {
  GetWalletReminders,
  UpdateWalletReminders,
  walletReminderPreviews,
} from '@fideleo/application';
import { parseApiEnvironment } from '@fideleo/config';
import {
  parseWalletReminderSettingsRequest,
  type WalletRemindersResponse,
} from '@fideleo/contracts';
import { PostgresWalletReminderSettingsRepository } from '@fideleo/database';
import {
  StaffAccessError,
  WalletReminderError,
  type WalletReminderOverview,
} from '@fideleo/domain';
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
} from '@nestjs/common';
import { Pool } from 'pg';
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

  constructor() {
    const environment = parseApiEnvironment(process.env);
    this.pool = new Pool({ connectionString: environment.DATABASE_URL });
    const repository = new PostgresWalletReminderSettingsRepository(this.pool);
    const now = () => new Date();
    this.getReminders = new GetWalletReminders({ repository, now });
    this.updateReminders = new UpdateWalletReminders({ repository, now });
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
