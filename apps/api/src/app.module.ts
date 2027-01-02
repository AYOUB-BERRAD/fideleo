import { CampaignsController, CampaignDependencies } from './campaigns.controller';
import {
  PublicDirectoryController,
  DirectorySettingsController,
  PublicDirectoryDependencies,
} from './public-directory.controller';
import { CrmGovernanceController, CrmGovernanceDependencies } from './crm-governance.controller';
import { SegmentsController, SegmentDependencies } from './segments.controller';
import { Customer360Controller, Customer360Dependencies } from './customer-360.controller';
import {
  Controller,
  type DynamicModule,
  Get,
  Module,
  Res,
  ServiceUnavailableException,
  Inject,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import type { WorkerOperationalHealth } from '@fideleo/database';
import { APP_GUARD } from '@nestjs/core';
import { checkRuntimeDependencies } from './dependency-probes';
import { OperationalHealthDependencies } from './operational-health';
import {
  AuthenticationGuard,
  createWorkOsSessionAuthenticator,
  SESSION_AUTHENTICATOR,
  type SessionAuthenticator,
  PublicRoute,
} from './authentication';
import { SessionController } from './session.controller';
import { StaffAuthorization } from './staff-authorization';
import { TenantDependencies, TenantsController } from './tenants.controller';
import { StoreDependencies, StoresController } from './stores.controller';
import {
  CustomerAuthenticationController,
  CustomerSessionController,
} from './customer-session.controller';
import { CustomerSessionDependencies, type CustomerSessions } from './customer-sessions';
import {
  BusinessMembershipsController,
  CustomerMembershipsController,
  MembershipDependencies,
  type MembershipOperations,
} from './memberships.controller';
import {
  ConsentDependencies,
  CustomerConsentPoliciesController,
  CustomerConsentsController,
  CustomerWalletConsentController,
  type ConsentOperations,
} from './consents.controller';
import {
  BirthdayDependencies,
  CustomerBirthdayController,
  type BirthdayOperations,
} from './birthdays.controller';
import {
  BusinessQrResolutionsController,
  CustomerQrDependencies,
  CustomerQrTokensController,
  type CustomerQrOperations,
} from './customer-qr.controller';
import { MerchantSignupController, MerchantSignupDependencies } from './merchant-signup.controller';
import { PlatformController, PlatformDependencies } from './platform.controller';
import { PublicOffersController } from './public-offers.controller';
import {
  BusinessResultsController,
  BusinessResultsDependencies,
} from './business-results.controller';
import {
  WalletMerchantMessagesController,
  WalletRemindersController,
  WalletRemindersDependencies,
} from './wallet-reminders.controller';
import {
  CustomerContactsController,
  CustomerContactsDependencies,
} from './customer-contacts.controller';
import {
  StoreTerminalActivationsController,
  StoreTerminalAwareSessionAuthenticator,
  StoreTerminalDependencies,
  StoreTerminalsController,
  type StoreTerminalOperations,
} from './store-terminals.controller';
import {
  BusinessWalletCardResolutionsController,
  CustomerWalletCardController,
  WalletCardDependencies,
  type WalletCardOperations,
} from './wallet-cards.controller';
import {
  PublicWalletCardImagesController,
  WalletCardDesignController,
  WalletCardDesignDependencies,
  type WalletCardDesignOperations,
} from './wallet-card-design.controller';
import {
  CustomerDataRightsController,
  CustomerDataRightsDependencies,
  type CustomerDataRightsOperations,
} from './customer-data-rights.controller';
import { ProgramDependencies, ProgramsController } from './programs.controller';
import {
  ActivitiesController,
  ActivityDependencies,
  type ActivityOperations,
} from './activities.controller';
import {
  CorrectableActivitiesController,
  LoyaltyAdjustmentDependencies,
  type LoyaltyAdjustmentOperations,
  LoyaltyAdjustmentsController,
} from './loyalty-adjustments.controller';
import {
  BusinessRewardsController,
  CustomerRewardsController,
  RewardDependencies,
  type RewardOperations,
} from './rewards.controller';
import {
  CustomerRewardGrantsController,
  RewardGrantDependencies,
  type RewardGrantOperations,
} from './reward-grants.controller';
import {
  CustomerRedemptionsController,
  RedemptionDependencies,
  StaffCounterRedemptionsController,
  StaffRedemptionsController,
  type RedemptionOperations,
} from './redemptions.controller';
import {
  CustomerMerchantDependencies,
  CustomerMerchantsController,
  type CustomerMerchantOperations,
} from './customer-merchants.controller';
import {
  CustomerLoyaltyController,
  CustomerLoyaltyDependencies,
  type CustomerLoyaltyOperations,
} from './customer-loyalty.controller';
import {
  BusinessOperationContextDependencies,
  BusinessOperationContextsController,
} from './business-operation-contexts.controller';
import {
  PosWebhookDependencies,
  PosWebhooksController,
  type PosWebhookOperations,
} from './pos-webhooks.controller';
import {
  BusinessPosController,
  BusinessPosDependencies,
  type BusinessPosOperations,
} from './business-pos.controller';
import { MerchantOnboardingController, OnboardingDependencies } from './onboarding.controller';
import {
  BusinessMembershipTierController,
  BusinessTierDefinitionsController,
  TierDependencies,
  type TierOperations,
} from './tiers.controller';
import {
  BusinessChallengeDefinitionsController,
  BusinessMembershipChallengesController,
  ChallengeDependencies,
  CustomerMembershipChallengesController,
  type ChallengeOperations,
} from './challenges.controller';
import {
  BusinessMembershipStreaksController,
  BusinessStreakRuleDefinitionsController,
  CustomerMembershipStreaksController,
  StreakDependencies,
  type StreakOperations,
} from './streaks.controller';
import {
  EngagementSimulationController,
  EngagementSimulationDependencies,
  type EngagementSimulationOperations,
} from './engagement-simulation.controller';

@Controller('health')
@PublicRoute()
class HealthController {
  constructor(
    @Inject(OperationalHealthDependencies)
    private readonly operationalHealth: OperationalHealthDependencies,
  ) {}

  @Get('live')
  live() {
    return { status: 'ok', service: 'fideleo-api', stage: 'scaffold' };
  }

  @Get('ready')
  async ready() {
    const report = await checkRuntimeDependencies();
    if (report.status !== 'ready') {
      throw new ServiceUnavailableException(report);
    }
    return report;
  }

  @Get('operations')
  async operations(@Res() response: FastifyReply): Promise<void> {
    const report = await this.operationalHealth.check();
    response
      .header('cache-control', 'no-store')
      .status(report.status === 'ok' ? 200 : 503)
      .send(report);
  }
}

// Add domain modules in Jira order. Health endpoints remain infrastructure-only.
@Module({})
export class AppModule {
  static register(
    options: {
      sessionAuthenticator?: SessionAuthenticator;
      customerSessions?: CustomerSessions;
      membershipOperations?: MembershipOperations;
      consentOperations?: ConsentOperations;
      birthdayOperations?: BirthdayOperations;
      customerQrOperations?: CustomerQrOperations;
      walletCardOperations?: WalletCardOperations;
      walletCardDesignOperations?: WalletCardDesignOperations;
      storeTerminalOperations?: StoreTerminalOperations;
      customerDataRightsOperations?: CustomerDataRightsOperations;
      activityOperations?: ActivityOperations;
      loyaltyAdjustmentOperations?: LoyaltyAdjustmentOperations;
      rewardOperations?: RewardOperations;
      rewardGrantOperations?: RewardGrantOperations;
      redemptionOperations?: RedemptionOperations;
      customerMerchantOperations?: CustomerMerchantOperations;
      customerLoyaltyOperations?: CustomerLoyaltyOperations;
      posWebhookOperations?: PosWebhookOperations;
      businessPosOperations?: BusinessPosOperations;
      tierOperations?: TierOperations;
      challengeOperations?: ChallengeOperations;
      streakOperations?: StreakOperations;
      engagementSimulationOperations?: EngagementSimulationOperations;
      workerOperationalHealth?: () => Promise<WorkerOperationalHealth>;
    } = {},
  ): DynamicModule {
    return {
      module: AppModule,
      controllers: [
        HealthController,
        PublicDirectoryController,
        DirectorySettingsController,
        Customer360Controller,
        SegmentsController,
        CampaignsController,
        CrmGovernanceController,
        SessionController,
        CustomerAuthenticationController,
        CustomerSessionController,
        CustomerMembershipsController,
        CustomerMerchantsController,
        CustomerLoyaltyController,
        BusinessMembershipsController,
        CustomerConsentPoliciesController,
        CustomerConsentsController,
        CustomerWalletConsentController,
        CustomerBirthdayController,
        CustomerQrTokensController,
        CustomerDataRightsController,
        BusinessQrResolutionsController,
        CustomerWalletCardController,
        BusinessWalletCardResolutionsController,
        StoreTerminalsController,
        StoreTerminalActivationsController,
        BusinessOperationContextsController,
        MerchantSignupController,
        PublicOffersController,
        PlatformController,
        BusinessResultsController,
        WalletRemindersController,
        WalletCardDesignController,
        PublicWalletCardImagesController,
        WalletMerchantMessagesController,
        CustomerContactsController,
        TenantsController,
        StoresController,
        ProgramsController,
        ActivitiesController,
        LoyaltyAdjustmentsController,
        CorrectableActivitiesController,
        BusinessRewardsController,
        CustomerRewardsController,
        CustomerRewardGrantsController,
        CustomerRedemptionsController,
        StaffRedemptionsController,
        StaffCounterRedemptionsController,
        PosWebhooksController,
        BusinessPosController,
        MerchantOnboardingController,
        BusinessTierDefinitionsController,
        BusinessMembershipTierController,
        BusinessChallengeDefinitionsController,
        BusinessMembershipChallengesController,
        CustomerMembershipChallengesController,
        BusinessStreakRuleDefinitionsController,
        BusinessMembershipStreaksController,
        CustomerMembershipStreaksController,
        EngagementSimulationController,
      ],
      providers: [
        options.workerOperationalHealth
          ? {
              provide: OperationalHealthDependencies,
              useValue: { check: options.workerOperationalHealth },
            }
          : OperationalHealthDependencies,
        PublicDirectoryDependencies,
        Customer360Dependencies,
        SegmentDependencies,
        CampaignDependencies,
        CrmGovernanceDependencies,
        TenantDependencies,
        MerchantSignupDependencies,
        PlatformDependencies,
        BusinessResultsDependencies,
        WalletRemindersDependencies,
        CustomerContactsDependencies,
        StoreDependencies,
        StaffAuthorization,
        BusinessOperationContextDependencies,
        ProgramDependencies,
        options.tierOperations
          ? { provide: TierDependencies, useValue: options.tierOperations }
          : TierDependencies,
        options.challengeOperations
          ? { provide: ChallengeDependencies, useValue: options.challengeOperations }
          : ChallengeDependencies,
        options.streakOperations
          ? { provide: StreakDependencies, useValue: options.streakOperations }
          : StreakDependencies,
        options.engagementSimulationOperations
          ? {
              provide: EngagementSimulationDependencies,
              useValue: options.engagementSimulationOperations,
            }
          : EngagementSimulationDependencies,
        options.activityOperations
          ? { provide: ActivityDependencies, useValue: options.activityOperations }
          : ActivityDependencies,
        options.loyaltyAdjustmentOperations
          ? {
              provide: LoyaltyAdjustmentDependencies,
              useValue: options.loyaltyAdjustmentOperations,
            }
          : LoyaltyAdjustmentDependencies,
        options.rewardOperations
          ? { provide: RewardDependencies, useValue: options.rewardOperations }
          : RewardDependencies,
        options.rewardGrantOperations
          ? { provide: RewardGrantDependencies, useValue: options.rewardGrantOperations }
          : RewardGrantDependencies,
        options.redemptionOperations
          ? { provide: RedemptionDependencies, useValue: options.redemptionOperations }
          : RedemptionDependencies,
        options.storeTerminalOperations
          ? { provide: StoreTerminalDependencies, useValue: options.storeTerminalOperations }
          : StoreTerminalDependencies,
        {
          provide: SESSION_AUTHENTICATOR,
          // FID-80 : un identifiant de caisse `fdt_…` est lu avant le jeton WorkOS.
          useFactory: (terminals: StoreTerminalOperations) =>
            new StoreTerminalAwareSessionAuthenticator(
              options.sessionAuthenticator ?? createWorkOsSessionAuthenticator(),
              terminals,
            ),
          inject: [StoreTerminalDependencies],
        },
        options.customerSessions
          ? { provide: CustomerSessionDependencies, useValue: options.customerSessions }
          : CustomerSessionDependencies,
        options.membershipOperations
          ? { provide: MembershipDependencies, useValue: options.membershipOperations }
          : MembershipDependencies,
        options.customerMerchantOperations
          ? { provide: CustomerMerchantDependencies, useValue: options.customerMerchantOperations }
          : CustomerMerchantDependencies,
        options.customerLoyaltyOperations
          ? { provide: CustomerLoyaltyDependencies, useValue: options.customerLoyaltyOperations }
          : CustomerLoyaltyDependencies,
        options.consentOperations
          ? { provide: ConsentDependencies, useValue: options.consentOperations }
          : ConsentDependencies,
        options.birthdayOperations
          ? { provide: BirthdayDependencies, useValue: options.birthdayOperations }
          : BirthdayDependencies,
        options.customerQrOperations
          ? { provide: CustomerQrDependencies, useValue: options.customerQrOperations }
          : CustomerQrDependencies,
        options.walletCardDesignOperations
          ? { provide: WalletCardDesignDependencies, useValue: options.walletCardDesignOperations }
          : WalletCardDesignDependencies,
        options.walletCardOperations
          ? { provide: WalletCardDependencies, useValue: options.walletCardOperations }
          : WalletCardDependencies,
        options.customerDataRightsOperations
          ? {
              provide: CustomerDataRightsDependencies,
              useValue: options.customerDataRightsOperations,
            }
          : CustomerDataRightsDependencies,
        options.posWebhookOperations
          ? { provide: PosWebhookDependencies, useValue: options.posWebhookOperations }
          : PosWebhookDependencies,
        options.businessPosOperations
          ? { provide: BusinessPosDependencies, useValue: options.businessPosOperations }
          : BusinessPosDependencies,
        OnboardingDependencies,
        AuthenticationGuard,
        { provide: APP_GUARD, useExisting: AuthenticationGuard },
      ],
    };
  }
}
