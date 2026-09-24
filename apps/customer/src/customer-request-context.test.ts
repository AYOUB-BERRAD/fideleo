import { describe, expect, it } from 'vitest';
import { CustomerRequestContext } from './customer-request-context';

describe('CustomerRequestContext session snapshots', () => {
  it('keeps a lifecycle snapshot current across navigation and ordinary requests', () => {
    const context = new CustomerRequestContext();
    context.changeCustomer('customer-a');
    const session = context.snapshotSession();

    context.selectMembership('membership-a');
    context.start('profile');

    expect(context.isSameSession(session)).toBe(true);
  });

  it('invalidates a lifecycle snapshot when the Customer session changes', () => {
    const context = new CustomerRequestContext();
    context.changeCustomer('customer-a');
    const sessionA = context.snapshotSession();

    context.changeCustomer('customer-b');

    expect(context.isSameSession(sessionA)).toBe(false);
  });
});
