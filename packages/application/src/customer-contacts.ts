import {
  customerContactLimit,
  customerContactRetentionDays,
  type CustomerContactPage,
  type CustomerContactRecord,
  type CustomerContactRepository,
  type CustomerContactStatus,
} from '@fideleo/domain';

export type CustomerContactErrorCode =
  | 'CUSTOMER_IMPORT_DISABLED'
  | 'CUSTOMER_CONTACT_LIMIT_REACHED'
  | 'CUSTOMER_CONTACT_NOT_FOUND';

export class CustomerContactError extends Error {
  constructor(readonly code: CustomerContactErrorCode) {
    super(code);
    this.name = 'CustomerContactError';
  }
}

export const customerContactPageSize = 50;

/**
 * Liste de clients à inviter (FID-107, ADR-025). Fideleo n'envoie rien : le commerçant invite
 * chaque personne depuis son propre WhatsApp.
 */
export class CustomerContacts {
  constructor(
    private readonly dependencies: {
      repository: CustomerContactRepository;
      /** false : ni import ni invitation ; lire, supprimer et noter un refus restent possibles. */
      enabled: boolean;
      now: () => Date;
      newId: () => string;
    },
  ) {}

  get enabled(): boolean {
    return this.dependencies.enabled;
  }

  list(query: {
    tenantId: string;
    status: CustomerContactStatus;
    cursor: string | null;
  }): Promise<CustomerContactPage> {
    return this.dependencies.repository.list({
      ...query,
      limit: customerContactPageSize,
      now: this.dependencies.now(),
    });
  }

  async import(command: {
    tenantId: string;
    staffMembershipId: string;
    attestationVersion: string;
    contacts: { name: string | null; phone: string }[];
  }): Promise<{ added: number; alreadyKnown: number; optedOut: number }> {
    this.assertEnabled();
    const now = this.dependencies.now();
    const result = await this.dependencies.repository.import({
      ...command,
      id: this.dependencies.newId(),
      now,
      expiresAt: new Date(now.getTime() + customerContactRetentionDays * 24 * 60 * 60 * 1000),
      limit: customerContactLimit,
    });
    if (result.status === 'LIMIT_REACHED')
      throw new CustomerContactError('CUSTOMER_CONTACT_LIMIT_REACHED');
    return { added: result.added, alreadyKnown: result.alreadyKnown, optedOut: result.optedOut };
  }

  async setStatus(command: {
    tenantId: string;
    contactId: string;
    status: CustomerContactStatus;
  }): Promise<CustomerContactRecord> {
    if (command.status === 'INVITED') this.assertEnabled();
    const contact = await this.dependencies.repository.setStatus({
      ...command,
      now: this.dependencies.now(),
    });
    if (!contact) throw new CustomerContactError('CUSTOMER_CONTACT_NOT_FOUND');
    return contact;
  }

  async remove(command: { tenantId: string; contactId: string }): Promise<void> {
    if (!(await this.dependencies.repository.remove(command)))
      throw new CustomerContactError('CUSTOMER_CONTACT_NOT_FOUND');
  }

  clear(tenantId: string): Promise<void> {
    return this.dependencies.repository.clear(tenantId);
  }

  private assertEnabled(): void {
    if (!this.dependencies.enabled) throw new CustomerContactError('CUSTOMER_IMPORT_DISABLED');
  }
}
