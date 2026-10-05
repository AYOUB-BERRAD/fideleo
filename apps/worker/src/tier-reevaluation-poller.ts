import { TierReevaluationConflictError, type TierReevaluationProcessor } from '@fideleo/domain';

export class TierReevaluationPoller {
  constructor(
    private readonly processor: TierReevaluationProcessor,
    private readonly batchSize: number,
    private readonly options: { now?: () => Date; retryDelayMs?: number } = {},
  ) {}

  async processOnce() {
    try {
      return await this.processor.processDue(this.options.now?.() ?? new Date(), this.batchSize);
    } catch (error) {
      if (!(error instanceof TierReevaluationConflictError)) throw error;
      console.warn(JSON.stringify({ code: 'TIER_REEVALUATION_CONFLICT', status: 'retry_pending' }));
      // Always cool down, even when another poller claimed work and the main loop will not sleep.
      await new Promise((resolve) => setTimeout(resolve, this.options.retryDelayMs ?? 1_000));
      return { claimed: 0, changed: 0 };
    }
  }
}
