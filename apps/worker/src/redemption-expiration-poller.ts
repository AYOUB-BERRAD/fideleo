import type { RedemptionExpirationProcessor } from '@fideleo/domain';

export class RedemptionExpirationPoller {
  constructor(
    private readonly processor: RedemptionExpirationProcessor,
    private readonly batchSize: number,
  ) {}

  processOnce() {
    return this.processor.processDue(this.batchSize);
  }
}
