import { randomUUID } from 'node:crypto';
import {
  assertPlatformOperator,
  PlatformConsole,
  type MerchantSubscriptionView,
} from '@fideleo/application';
import { parseApiEnvironment } from '@fideleo/config';
import {
  parseAssignSubscriptionRequest,
  parseCreateSubscriptionPlanRequest,
  parseRecordSubscriptionPaymentRequest,
  parseUpdateSubscriptionPlanRequest,
  parseUpdateSubscriptionSettingsRequest,
  type MerchantSubscriptionResponse,
  type PlatformCatalogResponse,
  type PlatformMerchantsResponse,
  type PlatformOperator,
  type PlatformOverviewResponse,
  type SubscriptionPlanResponse,
  type SubscriptionSettingsResponse,
} from '@fideleo/contracts';
import { PostgresPlatformRepository } from '@fideleo/database';
import { PlatformError, type SubscriptionPlan, type SubscriptionSettings } from '@fideleo/domain';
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
import type { Pool } from 'pg';
import { apiPool } from './database-pool';
import { CurrentIdentity, type AuthenticatedIdentity } from './authentication';
import { asValidationErrors, isUuid, problem, requestId } from './problem';

@Injectable()
export class PlatformDependencies implements OnModuleDestroy {
  private readonly pool: Pool;
  readonly console: PlatformConsole;
  /** Liste blanche lue au démarrage (ADR-017) : la vider coupe l'accès sans migration. */
  readonly operators: ReadonlySet<string>;

  constructor() {
    const environment = parseApiEnvironment(process.env);
    this.pool = apiPool(environment);
    this.operators = new Set(environment.FIDELEO_PLATFORM_OPERATORS);
    this.console = new PlatformConsole({
      repository: new PostgresPlatformRepository(this.pool),
      newId: randomUUID,
      now: () => new Date(),
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}

function iso(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

function planResponse(plan: SubscriptionPlan): SubscriptionPlanResponse {
  return {
    id: plan.id,
    code: plan.code,
    name: plan.name,
    monthlyPriceMad: plan.monthlyPriceMad,
    maxCustomers: plan.maxCustomers,
    maxStores: plan.maxStores,
    features: [...plan.features],
    status: plan.status,
    version: plan.version,
    updatedAt: plan.updatedAt.toISOString(),
  };
}

function settingsResponse(settings: SubscriptionSettings): SubscriptionSettingsResponse {
  return {
    trialDays: settings.trialDays,
    semiannualDiscountPercent: settings.semiannualDiscountPercent,
    annualDiscountPercent: settings.annualDiscountPercent,
    postTrialPlanId: settings.postTrialPlanId,
    version: settings.version,
    updatedAt: settings.updatedAt.toISOString(),
  };
}

function subscriptionResponse(view: MerchantSubscriptionView): MerchantSubscriptionResponse {
  const subscription = view.subscription;
  return {
    tenantId: view.tenantId,
    subscription:
      subscription === null
        ? null
        : {
            planId: subscription.planId,
            billingPeriod: subscription.billingPeriod,
            priceMad: subscription.priceMad,
            status: subscription.status,
            trialEndsAt: iso(subscription.trialEndsAt),
            paidUntil: iso(subscription.paidUntil),
            version: subscription.version,
          },
    status: view.effectiveStatus,
    trialEndsAt: iso(view.effectiveTrialEndsAt),
    payments: view.payments.map((payment) => ({
      id: payment.id,
      amountMad: payment.amountMad,
      method: payment.method,
      reference: payment.reference,
      receivedAt: payment.receivedAt.toISOString(),
      coveredUntil: payment.coveredUntil.toISOString(),
      recordedAt: payment.recordedAt.toISOString(),
      cancelledAt: iso(payment.cancelledAt),
    })),
  };
}

/**
 * FID-83 (ADR-017, accepté) : console superadmin. Réservée aux sessions Staff WorkOS de la liste
 * blanche `FIDELEO_PLATFORM_OPERATORS`. Fideleo n'encaisse rien : les règlements sont saisis à la
 * main après un virement ou des espèces reçus hors Fideleo.
 */
@Controller('platform')
export class PlatformController {
  constructor(@Inject(PlatformDependencies) private readonly dependencies: PlatformDependencies) {}

  private async run<T>(
    identity: AuthenticatedIdentity,
    header: string | undefined,
    operation: (actorRef: string, currentRequestId: string) => Promise<T>,
  ): Promise<T> {
    const currentRequestId = requestId(header);
    try {
      const actorRef = assertPlatformOperator(identity, this.dependencies.operators);
      return await operation(actorRef, currentRequestId);
    } catch (error) {
      if (!(error instanceof PlatformError)) throw error;
      if (error.code === 'PLATFORM_ACCESS_DENIED')
        throw problem(
          403,
          error.code,
          'Platform access denied',
          'This session cannot open the Fideleo console.',
          currentRequestId,
        );
      if (error.code === 'PLATFORM_NOT_FOUND')
        throw problem(404, error.code, 'Not found', error.message, currentRequestId);
      if (error.code === 'PLATFORM_VERSION_CONFLICT')
        throw problem(409, error.code, 'Version conflict', error.message, currentRequestId);
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        error.message,
        currentRequestId,
        [{ path: error.field ?? '$', code: 'INVALID_VALUE' }],
      );
    }
  }

  private parse<T>(parser: (value: unknown) => T, body: unknown, header?: string): T {
    try {
      return parser(body);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'The console payload is invalid.',
        requestId(header),
        asValidationErrors(error),
      );
    }
  }

  private tenantId(value: string, header?: string): string {
    if (!isUuid(value))
      throw problem(
        404,
        'PLATFORM_NOT_FOUND',
        'Not found',
        'Merchant not found.',
        requestId(header),
      );
    return value;
  }

  @Get('me')
  @Header('Cache-Control', 'no-store')
  me(
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') header?: string,
  ): Promise<PlatformOperator> {
    return this.run(identity, header, async () => ({ displayName: identity.displayName }));
  }

  @Get('overview')
  @Header('Cache-Control', 'no-store')
  overview(
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') header?: string,
  ): Promise<PlatformOverviewResponse> {
    return this.run(identity, header, () => this.dependencies.console.overview());
  }

  @Get('merchants')
  @Header('Cache-Control', 'no-store')
  merchants(
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') header?: string,
  ): Promise<PlatformMerchantsResponse> {
    return this.run(identity, header, async () => {
      const rows = await this.dependencies.console.listMerchants();
      return {
        items: rows.map((row) => ({
          tenantId: row.tenantId,
          tenantName: row.tenantName,
          tenantStatus: row.tenantStatus,
          createdAt: row.createdAt.toISOString(),
          activity: row.activity,
          city: row.city,
          planCode: row.planCode,
          planName: row.planName,
          billingPeriod: row.billingPeriod,
          priceMad: row.priceMad,
          status: row.effectiveStatus,
          trialEndsAt: iso(row.effectiveTrialEndsAt),
          paidUntil: iso(row.paidUntil),
          activeMembers: row.activeMembers,
          lastActivityAt: iso(row.lastActivityAt),
        })),
      };
    });
  }

  @Get('merchants/:tenantId/subscription')
  @Header('Cache-Control', 'no-store')
  subscription(
    @Param('tenantId') tenant: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') header?: string,
  ): Promise<MerchantSubscriptionResponse> {
    return this.run(identity, header, async () =>
      subscriptionResponse(
        await this.dependencies.console.merchantSubscription(this.tenantId(tenant, header)),
      ),
    );
  }

  @Put('merchants/:tenantId/subscription')
  @Header('Cache-Control', 'no-store')
  assign(
    @Param('tenantId') tenant: string,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') header?: string,
  ): Promise<MerchantSubscriptionResponse> {
    return this.run(identity, header, async (actorRef, currentRequestId) => {
      const command = this.parse(parseAssignSubscriptionRequest, body, header);
      return subscriptionResponse(
        await this.dependencies.console.assignSubscription(
          actorRef,
          currentRequestId,
          this.tenantId(tenant, header),
          command.expectedVersion,
          {
            planId: command.planId,
            billingPeriod: command.billingPeriod,
            status: command.status,
            trialEndsAt: command.trialEndsAt ? new Date(command.trialEndsAt) : null,
          },
        ),
      );
    });
  }

  @Post('merchants/:tenantId/payments')
  @Header('Cache-Control', 'no-store')
  recordPayment(
    @Param('tenantId') tenant: string,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') header?: string,
  ): Promise<MerchantSubscriptionResponse> {
    return this.run(identity, header, async (actorRef, currentRequestId) => {
      const command = this.parse(parseRecordSubscriptionPaymentRequest, body, header);
      return subscriptionResponse(
        await this.dependencies.console.recordPayment(
          actorRef,
          currentRequestId,
          this.tenantId(tenant, header),
          {
            amountMad: command.amountMad,
            method: command.method,
            reference: command.reference ?? null,
            receivedAt: new Date(command.receivedAt),
          },
        ),
      );
    });
  }

  @Post('merchants/:tenantId/payments/:paymentId/cancel')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  cancelPayment(
    @Param('tenantId') tenant: string,
    @Param('paymentId') paymentId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') header?: string,
  ): Promise<MerchantSubscriptionResponse> {
    return this.run(identity, header, async (actorRef, currentRequestId) => {
      if (!isUuid(paymentId)) throw new PlatformError('PLATFORM_NOT_FOUND', 'Payment not found.');
      return subscriptionResponse(
        await this.dependencies.console.cancelPayment(
          actorRef,
          currentRequestId,
          this.tenantId(tenant, header),
          paymentId,
        ),
      );
    });
  }

  @Get('catalog')
  @Header('Cache-Control', 'no-store')
  catalog(
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') header?: string,
  ): Promise<PlatformCatalogResponse> {
    return this.run(identity, header, async () => {
      const catalog = await this.dependencies.console.catalog();
      return {
        plans: catalog.plans.map(planResponse),
        settings: settingsResponse(catalog.settings),
      };
    });
  }

  @Post('plans')
  @Header('Cache-Control', 'no-store')
  createPlan(
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') header?: string,
  ): Promise<SubscriptionPlanResponse> {
    return this.run(identity, header, async (actorRef, currentRequestId) =>
      planResponse(
        await this.dependencies.console.createPlan(
          actorRef,
          currentRequestId,
          this.parse(parseCreateSubscriptionPlanRequest, body, header),
        ),
      ),
    );
  }

  @Put('plans/:planId')
  @Header('Cache-Control', 'no-store')
  updatePlan(
    @Param('planId') planId: string,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') header?: string,
  ): Promise<SubscriptionPlanResponse> {
    return this.run(identity, header, async (actorRef, currentRequestId) => {
      if (!isUuid(planId)) throw new PlatformError('PLATFORM_NOT_FOUND', 'Plan not found.');
      const { expectedVersion, ...input } = this.parse(
        parseUpdateSubscriptionPlanRequest,
        body,
        header,
      );
      return planResponse(
        await this.dependencies.console.updatePlan(
          actorRef,
          currentRequestId,
          planId,
          expectedVersion,
          input,
        ),
      );
    });
  }

  @Put('settings')
  @Header('Cache-Control', 'no-store')
  updateSettings(
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') header?: string,
  ): Promise<SubscriptionSettingsResponse> {
    return this.run(identity, header, async (actorRef, currentRequestId) => {
      const { expectedVersion, ...input } = this.parse(
        parseUpdateSubscriptionSettingsRequest,
        body,
        header,
      );
      return settingsResponse(
        await this.dependencies.console.updateSettings(
          actorRef,
          currentRequestId,
          expectedVersion,
          input,
        ),
      );
    });
  }
}
