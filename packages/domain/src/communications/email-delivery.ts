export type EmailDeliveryObservedStatus = 'ACCEPTED' | 'DELIVERED' | 'BOUNCED' | 'COMPLAINED';

/** Opaque delivery coordinates. Deliberately excludes addresses, content and Customer ids. */
export interface EmailDeliveryCommand {
  attemptId: string;
  providerKey: string;
  tenantId: string;
  campaignId: string;
  campaignVersion: number;
  membershipId: string;
}

export type EmailDeliverySendResult =
  | { outcome: 'OBSERVED'; status: EmailDeliveryObservedStatus; providerReference: string }
  | { outcome: 'REJECTED'; retryable: boolean; code: string }
  | { outcome: 'UNKNOWN'; code: string };

export type EmailDeliveryLookupResult =
  | { outcome: 'OBSERVED'; status: EmailDeliveryObservedStatus; providerReference: string }
  | { outcome: 'NOT_FOUND' }
  | { outcome: 'UNKNOWN'; code: string };

export interface EmailDeliveryProvider {
  send(command: EmailDeliveryCommand): Promise<EmailDeliverySendResult>;
  lookup(command: EmailDeliveryCommand): Promise<EmailDeliveryLookupResult>;
}

export interface EmailDeliveryCallbackEvent {
  providerKey: string;
  providerEventId: string;
  status: EmailDeliveryObservedStatus;
  providerReference: string | null;
  observedAt: Date;
}

export type SimulatorBehavior = 'ACCEPT' | 'BOUNCE' | 'REJECT' | 'ACCEPT_THEN_TIMEOUT';

/** Deterministic, in-memory and network-free provider for tests only. */
export class DeterministicEmailDeliverySimulator implements EmailDeliveryProvider {
  private readonly observations = new Map<
    string,
    { status: EmailDeliveryObservedStatus; providerReference: string }
  >();
  private readonly sends = new Map<string, number>();

  constructor(private readonly behavior: SimulatorBehavior = 'ACCEPT') {}

  async send(command: EmailDeliveryCommand): Promise<EmailDeliverySendResult> {
    const existing = this.observations.get(command.providerKey);
    if (existing) return { outcome: 'OBSERVED', ...existing };
    this.sends.set(command.providerKey, (this.sends.get(command.providerKey) ?? 0) + 1);
    if (this.behavior === 'REJECT')
      return { outcome: 'REJECTED', retryable: true, code: 'SIMULATED_REJECTION' };
    const observation = {
      status: this.behavior === 'BOUNCE' ? ('BOUNCED' as const) : ('ACCEPTED' as const),
      providerReference: `sim:${command.providerKey}`,
    };
    this.observations.set(command.providerKey, observation);
    if (this.behavior === 'ACCEPT_THEN_TIMEOUT')
      return { outcome: 'UNKNOWN', code: 'SIMULATED_AMBIGUOUS_TIMEOUT' };
    return { outcome: 'OBSERVED', ...observation };
  }

  async lookup(command: EmailDeliveryCommand): Promise<EmailDeliveryLookupResult> {
    const observed = this.observations.get(command.providerKey);
    return observed ? { outcome: 'OBSERVED', ...observed } : { outcome: 'NOT_FOUND' };
  }

  sendCount(providerKey: string): number {
    return this.sends.get(providerKey) ?? 0;
  }
}

/** Runtime default: fail closed. Phase A never configures a live provider. */
export class DisabledEmailDeliveryProvider implements EmailDeliveryProvider {
  async send(_command: EmailDeliveryCommand): Promise<EmailDeliverySendResult> {
    void _command;
    return { outcome: 'REJECTED', retryable: false, code: 'DELIVERY_NOT_CONFIGURED' };
  }

  async lookup(_command: EmailDeliveryCommand): Promise<EmailDeliveryLookupResult> {
    void _command;
    return { outcome: 'UNKNOWN', code: 'DELIVERY_NOT_CONFIGURED' };
  }
}
