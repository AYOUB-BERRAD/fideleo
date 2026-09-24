import { describe, expect, it } from 'vitest';
import { posEventTypesV1 } from './pos';

describe('POS integration vocabulary', () => {
  it('exposes only the three provider-neutral observations in V1', () => {
    expect(posEventTypesV1).toEqual(['SaleObserved', 'VisitObserved', 'SaleReversed']);
    expect(posEventTypesV1).not.toEqual(
      expect.arrayContaining([
        'PaymentAuthorized',
        'PaymentCaptured',
        'PaymentSettled',
        'RefundExecuted',
        'WalletDebited',
      ]),
    );
  });
});
