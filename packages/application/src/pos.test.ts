import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PosEventV1, SaleObservedV1 } from '@fideleo/domain';
import type { ContractPosScenarioError } from './pos';
import { ContractPosSimulator, type PosEventPort, validateContractPosScenario } from './pos';

class RecordingPort implements PosEventPort {
  readonly received: PosEventV1[] = [];

  async receive(event: PosEventV1): Promise<void> {
    this.received.push(event);
  }
}

async function contractFixture(name: string): Promise<unknown> {
  return JSON.parse(
    await readFile(
      path.join(process.cwd(), 'packages', 'contracts', 'fixtures', 'pos', 'v1', `${name}.json`),
      'utf8',
    ),
  ) as unknown;
}

describe('ContractPosSimulator', () => {
  it('emits deterministic sale, visit and reversal observations through the port', async () => {
    const firstPort = new RecordingPort();
    const secondPort = new RecordingPort();
    const first = new ContractPosSimulator(firstPort);
    const second = new ContractPosSimulator(secondPort);

    for (const scenario of ['sale', 'visit', 'sale-reversed'] as const) {
      await first.run(scenario);
      await second.run(scenario);
    }

    expect(firstPort.received.map(({ type }) => type)).toEqual([
      'SaleObserved',
      'VisitObserved',
      'SaleReversed',
    ]);
    expect(firstPort.received).toEqual(secondPort.received);
  });

  it('stays aligned with the public contract fixtures', async () => {
    const simulator = new ContractPosSimulator(new RecordingPort());
    expect(simulator.eventsFor('sale')).toEqual([await contractFixture('sale')]);
    expect(simulator.eventsFor('visit')).toEqual([await contractFixture('visit')]);
    expect(simulator.eventsFor('sale-reversed')).toEqual([await contractFixture('sale-reversed')]);
    expect(simulator.eventsFor('duplicate-sale')).toEqual(await contractFixture('duplicate-sale'));
    expect(simulator.eventsFor('partial-reversal')).toEqual(
      await contractFixture('partial-reversal'),
    );
    expect(simulator.eventsFor('out-of-order')).toEqual(await contractFixture('out-of-order'));
  });

  it('delivers the exact duplicate twice without deduplicating it', async () => {
    const port = new RecordingPort();
    const result = await new ContractPosSimulator(port).run('duplicate-sale');

    expect(port.received).toHaveLength(2);
    expect(port.received[0]).toEqual(port.received[1]);
    expect(port.received[0]?.eventId).toBe(port.received[1]?.eventId);
    expect(result.emittedEventIds).toEqual(['sim-event-sale-001', 'sim-event-sale-001']);
  });

  it('transports a reversal before its original sale without reconciling it', async () => {
    const port = new RecordingPort();
    await new ContractPosSimulator(port).run('out-of-order');

    expect(port.received.map(({ type }) => type)).toEqual(['SaleReversed', 'SaleObserved']);
    expect(port.received[0]).toMatchObject({
      payload: { originalSaleRef: 'sim-sale-late-001' },
    });
    expect(port.received[1]).toMatchObject({ payload: { saleRef: 'sim-sale-late-001' } });
  });

  it('labels every diagnostic result as simulator-only without a provider claim', async () => {
    const result = await new ContractPosSimulator(new RecordingPort()).run('sale');
    expect(result).toMatchObject({ kind: 'SIMULATOR', source: 'CONTRACT_SIMULATOR' });
    expect(JSON.stringify(result)).not.toMatch(/provider supported/iu);
  });

  it('supports a coherent partial reversal without executing payment or loyalty effects', async () => {
    const port = new RecordingPort();
    await new ContractPosSimulator(port).run('partial-reversal');
    expect(port.received).toMatchObject([
      { type: 'SaleObserved', payload: { amountMinor: '10000', currency: 'EUR' } },
      { type: 'SaleReversed', payload: { reversedMinor: '2500', currency: 'EUR' } },
    ]);
  });

  it('rejects a conflicting duplicate event id locally', () => {
    const simulator = new ContractPosSimulator(new RecordingPort());
    const original = simulator.eventsFor('sale')[0] as SaleObservedV1;
    const conflict: SaleObservedV1 = {
      ...original,
      payload: { ...original.payload, amountMinor: '12501' },
    };
    expect(() => validateContractPosScenario([original, conflict])).toThrowError(
      expect.objectContaining<Partial<ContractPosScenarioError>>({
        code: 'DUPLICATE_EVENT_CONTENT_CONFLICT',
      }),
    );
  });

  it('rejects an in-scenario reversal currency mismatch without implementing FX', () => {
    const simulator = new ContractPosSimulator(new RecordingPort());
    const sale = simulator.eventsFor('sale')[0] as SaleObservedV1;
    const reversal = simulator.eventsFor('sale-reversed')[0];
    if (reversal?.type !== 'SaleReversed') throw new Error('Expected reversal fixture.');
    expect(() =>
      validateContractPosScenario([
        sale,
        {
          ...reversal,
          payload: { ...reversal.payload, originalSaleRef: sale.payload.saleRef, currency: 'EUR' },
        },
      ]),
    ).toThrowError(
      expect.objectContaining<Partial<ContractPosScenarioError>>({
        code: 'REVERSAL_CURRENCY_MISMATCH',
      }),
    );
  });
});
