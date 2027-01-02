export { discoverMigrations, runMigrations } from './migrations';
export type { Migration, MigrationResult } from './migrations';
export {
  withCustomerTenantTransaction,
  withCustomerTransaction,
  withTenantTransaction,
} from './tenant-context';
export type { TenantDatabaseOperation } from './tenant-context';
export { PostgresTenantRepository } from './tenants';
export { PostgresStoreRepository } from './stores';
export { PostgresBusinessResultsReader } from './business-results';
export {
  PostgresStaffAccessRepository,
  PostgresStaffOperationContextRepository,
  PostgresStaffTenantOnboardingRepository,
} from './staff-access';
export { PostgresCustomerRepository } from './customers';
export {
  PostgresCustomerDataRightsRepository,
  PostgresCustomerErasureJournalRepository,
  PostgresCustomerErasureRecoveryRepository,
} from './customer-data-rights';
export { PostgresCustomerQrRepository } from './customer-qr';
export { PostgresStoreTerminalRepository } from './store-terminals';
export { PostgresMerchantSignupRepository } from './merchant-signup';
export { PostgresPlatformRepository } from './platform-subscriptions';
export { PostgresWalletCardRepository } from './wallet-cards';
export {
  PostgresWalletCardDesignRepository,
  type StoredWalletCardDesign,
} from './wallet-card-design';
export { PostgresWalletCardSyncRepository, readReadyReward } from './wallet-card-sync';
export {
  PostgresMembershipBirthdayRepository,
  PostgresWalletMerchantMessageRepository,
  PostgresWalletReminderRepository,
  PostgresWalletReminderSettingsRepository,
  type SetBirthdayResult,
} from './wallet-reminders';
export { PostgresMembershipRepository } from './memberships';
export {
  PostgresCustomerContactPurger,
  PostgresCustomerContactRepository,
} from './customer-contacts';
export { PostgresCustomerMerchantDirectoryRepository } from './customer-merchants';
export { PostgresCustomerLoyaltyHistoryRepository } from './customer-loyalty';
export { PostgresConsentRepository } from './consents';
export { PostgresProgramRepository } from './programs';
export { PostgresEngagementSimulationSource } from './engagement-simulation';
export {
  PostgresLoyaltyLedgerRepository,
  PostgresLoyaltyProjectionRebuilder,
} from './loyalty-ledger';
export * from './async-reliability';
export * from './activities';
export * from './loyalty-adjustments';
export * from './loyalty-fifo';
export * from './rewards';
export * from './reward-grants';
export * from './tiers';
export * from './challenges';
export * from './streaks';
export * from './redemptions';
export * from './pos-webhooks';
export * from './pos-reconciliation';
export * from './pos-management';
export * from './onboarding';
export { PostgresCustomer360Repository } from './customer-360';
export { PostgresSegmentRepository } from './segments';

export * from './crm-governance';
export { PostgresPublicDirectoryRepository } from './public-directory';

export * from './campaigns';
export * from './communications-delivery';
export * from './operational-observability';
