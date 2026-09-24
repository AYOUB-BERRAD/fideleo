export const posEventTypesV1 = ['SaleObserved', 'VisitObserved', 'SaleReversed'] as const;
export type PosEventTypeV1 = (typeof posEventTypesV1)[number];

interface PosEventBaseV1<Type extends PosEventTypeV1, Payload> {
  readonly schemaVersion: 1;
  readonly eventId: string;
  readonly type: Type;
  readonly externalStoreRef: string;
  readonly occurredAt: string;
  readonly payload: Payload;
}

export interface SaleObservedPayloadV1 {
  readonly saleRef: string;
  readonly externalMemberRef?: string;
  readonly amountMinor: string;
  readonly currency: string;
}

export interface VisitObservedPayloadV1 {
  readonly visitRef: string;
  readonly externalMemberRef?: string;
}

export interface SaleReversedPayloadV1 {
  readonly reversalRef: string;
  readonly originalSaleRef: string;
  readonly externalMemberRef?: string;
  readonly reversedMinor: string;
  readonly currency: string;
}

export type SaleObservedV1 = PosEventBaseV1<'SaleObserved', SaleObservedPayloadV1>;
export type VisitObservedV1 = PosEventBaseV1<'VisitObserved', VisitObservedPayloadV1>;
export type SaleReversedV1 = PosEventBaseV1<'SaleReversed', SaleReversedPayloadV1>;

/**
 * Provider-neutral observation received at the POS integration boundary.
 * It is neither a Fideleo domain event nor an instruction to take payment.
 */
export type PosEventV1 = SaleObservedV1 | VisitObservedV1 | SaleReversedV1;
