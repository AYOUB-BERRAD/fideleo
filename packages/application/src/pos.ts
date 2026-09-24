import type { PosEventV1, SaleObservedV1, SaleReversedV1, VisitObservedV1 } from '@fideleo/domain';

export type { PosEventV1 } from '@fideleo/domain';

export interface PosEventPort {
  receive(event: PosEventV1): Promise<void>;
}

export const contractPosScenarioNames = [
  'sale',
  'visit',
  'sale-reversed',
  'duplicate-sale',
  'partial-reversal',
  'out-of-order',
] as const;
export type ContractPosScenarioName = (typeof contractPosScenarioNames)[number];

export type ContractPosScenarioErrorCode =
  | 'DUPLICATE_EVENT_CONTENT_CONFLICT'
  | 'REVERSAL_CURRENCY_MISMATCH';

export class ContractPosScenarioError extends Error {
  constructor(
    readonly code: ContractPosScenarioErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ContractPosScenarioError';
  }
}

const sale: SaleObservedV1 = {
  schemaVersion: 1,
  eventId: 'sim-event-sale-001',
  type: 'SaleObserved',
  externalStoreRef: 'sim-store-001',
  occurredAt: '2026-09-24T10:00:00Z',
  payload: {
    saleRef: 'sim-sale-001',
    externalMemberRef: 'sim-member-001',
    amountMinor: '12500',
    currency: 'MAD',
  },
};

const visit: VisitObservedV1 = {
  schemaVersion: 1,
  eventId: 'sim-event-visit-001',
  type: 'VisitObserved',
  externalStoreRef: 'sim-store-001',
  occurredAt: '2026-09-24T10:05:00+00:00',
  payload: {
    visitRef: 'sim-visit-001',
    externalMemberRef: 'sim-member-001',
  },
};

const reversal: SaleReversedV1 = {
  schemaVersion: 1,
  eventId: 'sim-event-return-001',
  type: 'SaleReversed',
  externalStoreRef: 'sim-store-001',
  occurredAt: '2026-09-24T11:00:00Z',
  payload: {
    reversalRef: 'sim-return-001',
    originalSaleRef: 'sim-sale-001',
    externalMemberRef: 'sim-member-001',
    reversedMinor: '12500',
    currency: 'MAD',
  },
};

const partialSale: SaleObservedV1 = {
  schemaVersion: 1,
  eventId: 'sim-event-sale-partial-001',
  type: 'SaleObserved',
  externalStoreRef: 'sim-store-001',
  occurredAt: '2026-09-24T13:00:00Z',
  payload: {
    saleRef: 'sim-sale-partial-001',
    amountMinor: '10000',
    currency: 'EUR',
  },
};

const partialReversal: SaleReversedV1 = {
  schemaVersion: 1,
  eventId: 'sim-event-return-partial-001',
  type: 'SaleReversed',
  externalStoreRef: 'sim-store-001',
  occurredAt: '2026-09-24T13:30:00Z',
  payload: {
    reversalRef: 'sim-return-partial-001',
    originalSaleRef: 'sim-sale-partial-001',
    reversedMinor: '2500',
    currency: 'EUR',
  },
};

const lateSaleReversal: SaleReversedV1 = {
  schemaVersion: 1,
  eventId: 'sim-event-return-late-sale-001',
  type: 'SaleReversed',
  externalStoreRef: 'sim-store-001',
  occurredAt: '2026-09-24T09:59:00Z',
  payload: {
    reversalRef: 'sim-return-late-sale-001',
    originalSaleRef: 'sim-sale-late-001',
    reversedMinor: '2500',
    currency: 'MAD',
  },
};

const lateSale: SaleObservedV1 = {
  schemaVersion: 1,
  eventId: 'sim-event-sale-late-001',
  type: 'SaleObserved',
  externalStoreRef: 'sim-store-001',
  occurredAt: '2026-09-24T09:58:00Z',
  payload: {
    saleRef: 'sim-sale-late-001',
    amountMinor: '5000',
    currency: 'MAD',
  },
};

const scenarios: Record<ContractPosScenarioName, readonly PosEventV1[]> = {
  sale: [sale],
  visit: [visit],
  'sale-reversed': [reversal],
  'duplicate-sale': [sale, sale],
  'partial-reversal': [partialSale, partialReversal],
  'out-of-order': [lateSaleReversal, lateSale],
};

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value).sort(([left], [right]) => left.localeCompare(right));
    return `{${entries
      .map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

export function validateContractPosScenario(events: readonly PosEventV1[]): void {
  const contentByEventId = new Map<string, string>();
  const currencyBySaleRef = new Map<string, string>();

  for (const event of events) {
    if (event.type === 'SaleObserved') {
      currencyBySaleRef.set(event.payload.saleRef, event.payload.currency);
    }
    const content = canonicalJson(event);
    const existing = contentByEventId.get(event.eventId);
    if (existing !== undefined && existing !== content) {
      throw new ContractPosScenarioError(
        'DUPLICATE_EVENT_CONTENT_CONFLICT',
        `Simulator event ${event.eventId} has conflicting content.`,
      );
    }
    contentByEventId.set(event.eventId, content);
  }

  for (const event of events) {
    if (event.type !== 'SaleReversed') continue;
    const saleCurrency = currencyBySaleRef.get(event.payload.originalSaleRef);
    if (saleCurrency !== undefined && saleCurrency !== event.payload.currency) {
      throw new ContractPosScenarioError(
        'REVERSAL_CURRENCY_MISMATCH',
        `Simulator reversal ${event.payload.reversalRef} does not match its sale currency.`,
      );
    }
  }
}

export interface ContractPosSimulationResult {
  readonly kind: 'SIMULATOR';
  readonly source: 'CONTRACT_SIMULATOR';
  readonly scenario: ContractPosScenarioName;
  readonly emittedEventIds: readonly string[];
}

export class ContractPosSimulator {
  readonly kind = 'SIMULATOR' as const;
  readonly source = 'CONTRACT_SIMULATOR' as const;

  constructor(private readonly port: PosEventPort) {}

  eventsFor(scenario: ContractPosScenarioName): readonly PosEventV1[] {
    return scenarios[scenario].map((event) => structuredClone(event));
  }

  async run(scenario: ContractPosScenarioName): Promise<ContractPosSimulationResult> {
    const events = this.eventsFor(scenario);
    validateContractPosScenario(events);
    for (const event of events) await this.port.receive(event);
    return {
      kind: this.kind,
      source: this.source,
      scenario,
      emittedEventIds: events.map(({ eventId }) => eventId),
    };
  }
}
