import type { PostgresPosInboxProcessor } from '@fideleo/database';

export class PosInboxPoller {
  constructor(private readonly processor: Pick<PostgresPosInboxProcessor, 'processOnce'>) {}

  processOnce() {
    return this.processor.processOnce();
  }
}
