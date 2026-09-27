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

  it('rejects a stale engagement response after a rapid Membership change', () => {
    const context = new CustomerRequestContext();
    context.changeCustomer('customer-a');
    context.selectMembership('membership-a');
    const requestA = context.start('engagement');

    context.selectMembership('membership-b');
    const requestB = context.start('engagement');

    expect(context.isCurrent(requestA)).toBe(false);
    expect(context.isCurrent(requestB)).toBe(true);
  });
});
