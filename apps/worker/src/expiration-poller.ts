import type { ExpirationBatchResult, LoyaltyExpirationProcessor } from '@fideleo/domain';

export class LoyaltyExpirationPoller {
  constructor(
    private readonly processor: LoyaltyExpirationProcessor,
    private readonly batchSize: number,
    private readonly now: () => Date = () => new Date(),
  ) {}

  processOnce(): Promise<ExpirationBatchResult> {
    return this.processor.processDue(this.now(), this.batchSize);
  }
}
