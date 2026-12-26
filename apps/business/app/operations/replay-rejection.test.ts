import { describe, expect, it } from 'vitest';
import { OperationApiError, replayRejection } from './operations-console';

describe('Passages gardés et session expirée (FID-102)', () => {
  it('garde le passage si la session est à renouveler, le refuse si la caisse est coupée', () => {
    expect(replayRejection(new OperationApiError(401, 'SESSION_EXPIRED', ''))).toBeNull();
    expect(replayRejection(new OperationApiError(401, 'SESSION_INVALID', ''))).toEqual({
      status: 401,
      code: 'SESSION_INVALID',
    });
  });
});
