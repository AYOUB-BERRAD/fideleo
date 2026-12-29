import type {
  LoyaltyAdjustmentCommandGateway,
  LoyaltyAdjustmentResult,
  RecordLoyaltyAdjustmentCommand,
} from '@fideleo/domain';
import { describe, expect, it, vi } from 'vitest';
import { RecordLoyaltyAdjustment } from './loyalty-adjustments';

describe('RecordLoyaltyAdjustment', () => {
  it('delegates activity scope lookup and the validated command to its gateway', async () => {
    const command: RecordLoyaltyAdjustmentCommand = {
      tenantId: '00000000-0000-4000-8000-000000000001',
      idempotencyKey: 'retry-1',
      requestId: '00000000-0000-4000-8000-000000000002',
      actorRef: 'staff-membership:00000000-0000-4000-8000-000000000003',
      activityId: '00000000-0000-4000-8000-000000000004',
      kind: 'RETURN',
      sourceRef: 'return:42',
      quantity: 7n,
      reason: 'Qualifying purchase returned.',
    };
    const result: LoyaltyAdjustmentResult = {
      adjustmentId: '00000000-0000-4000-8000-000000000005',
      activityId: command.activityId,
      kind: 'RETURN',
      unit: 'POINTS',
      quantity: '7',
      ledgerEntryId: '00000000-0000-4000-8000-000000000006',
      balance: '-5',
      available: '0',
      debt: '5',
    };
    const gateway: LoyaltyAdjustmentCommandGateway = {
      listCorrectableActivities: vi.fn().mockResolvedValue([]),
      findActivityStore: vi.fn().mockResolvedValue('00000000-0000-4000-8000-000000000007'),
      record: vi.fn().mockResolvedValue({ replayed: false, result }),
    };
    const useCase = new RecordLoyaltyAdjustment(gateway);

    await expect(useCase.findActivityStore(command.tenantId, command.activityId)).resolves.toBe(
      '00000000-0000-4000-8000-000000000007',
    );
    await expect(
      useCase.listCorrectableActivities(command.tenantId, 'member', ['store']),
    ).resolves.toEqual([]);
    expect(gateway.listCorrectableActivities).toHaveBeenCalledWith(command.tenantId, 'member', [
      'store',
    ]);
    await expect(useCase.execute(command)).resolves.toEqual({ replayed: false, result });
    expect(gateway.record).toHaveBeenCalledWith(command);
  });
});
