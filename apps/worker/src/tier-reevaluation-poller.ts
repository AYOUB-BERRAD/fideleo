import type { TierReevaluationProcessor } from '@fideleo/domain';

export class TierReevaluationPoller {
  constructor(
    private readonly processor: TierReevaluationProcessor,
    private readonly batchSize: number,
    private readonly now: () => Date = () => new Date(),
  ) {}

  processOnce() {
    return this.processor.processDue(this.now(), this.batchSize);
  }
}
