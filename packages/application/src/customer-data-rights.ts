import {
  createCustomerExportGrant,
  CustomerDataRightsError,
  reconstituteCustomerErasureTombstone,
  type Customer,
  type CustomerDataExport,
  type CustomerDataRightsRepository,
  type CustomerErasureJournalRepository,
  type CustomerErasureRecoveryRepository,
  type CustomerErasureReplayResult,
  type CustomerErasureTombstone,
  type CustomerExportGrant,
} from '@fideleo/domain';

export interface CustomerDataRightsDependencies {
  repository: CustomerDataRightsRepository;
  newId: () => string;
  now: () => Date;
}

export interface CustomerIdentityErasurePort {
  eraseIdentity(provider: string, subject: string): Promise<void>;
}

export interface ResumePendingCustomerErasuresResult {
  applied: number;
  pending: number;
  failed: number;
}

function unavailable(message: string): CustomerDataRightsError {
  return new CustomerDataRightsError('CUSTOMER_EXPORT_UNAVAILABLE', message);
}

export class RequestCustomerExport {
  constructor(private readonly dependencies: CustomerDataRightsDependencies) {}

  async execute(customer: Customer): Promise<CustomerExportGrant> {
    const grant = createCustomerExportGrant({
      id: this.dependencies.newId(),
      customer,
      issuedAt: this.dependencies.now(),
    });
    const created = await this.dependencies.repository.createExportGrant(grant);
    if (!created) {
      throw unavailable('A new Customer export is unavailable for this account.');
    }
    return created;
  }
}

export class DownloadCustomerExport {
  constructor(private readonly dependencies: CustomerDataRightsDependencies) {}

  async execute(customer: Customer, exportId: string): Promise<CustomerDataExport> {
    const exported = await this.dependencies.repository.downloadExport({
      customerId: customer.id,
      exportId,
      now: this.dependencies.now(),
    });
    if (!exported) {
      throw unavailable('The Customer export grant is unavailable, revoked, or expired.');
    }
    return exported;
  }
}

export class CloseCustomer {
  constructor(private readonly dependencies: CustomerDataRightsDependencies) {}

  async execute(customer: Customer, revokeSession: () => Promise<void>): Promise<Customer> {
    const closed = await this.dependencies.repository.closeCustomer(
      customer.id,
      this.dependencies.now(),
    );
    if (!closed) {
      throw new CustomerDataRightsError(
        'CUSTOMER_CLOSED',
        'The Customer account is not available.',
      );
    }
    await revokeSession();
    return closed;
  }
}

export class EraseCustomer {
  constructor(
    private readonly dependencies: CustomerDataRightsDependencies,
    private readonly identityProvider: CustomerIdentityErasurePort,
  ) {}

  async execute(customer: Customer): Promise<Customer> {
    const tombstone = await this.dependencies.repository.requestErasure({
      id: this.dependencies.newId(),
      customerId: customer.id,
      requestedAt: this.dependencies.now(),
    });
    if (!tombstone) {
      throw new CustomerDataRightsError(
        'CUSTOMER_ERASURE_INVALID',
        'The Customer account is not available for erasure.',
      );
    }

    if (customer.provider !== 'erased') {
      await this.identityProvider.eraseIdentity(customer.provider, customer.subject);
    }
    const erased = await this.dependencies.repository.applyErasure({
      id: this.dependencies.newId(),
      customerId: tombstone.customerId,
    });
    if (!erased) {
      throw new CustomerDataRightsError(
        'CUSTOMER_ERASURE_INVALID',
        'The journaled Customer erasure could not be applied.',
      );
    }
    return erased;
  }
}

export function serializeCustomerErasureJournal(tombstones: CustomerErasureTombstone[]): string {
  return tombstones
    .map((entry) => {
      const value = reconstituteCustomerErasureTombstone(entry);
      return JSON.stringify({
        schemaVersion: value.schemaVersion,
        customerId: value.customerId,
        erasedAt: value.erasedAt.toISOString(),
      });
    })
    .join('\n');
}

export function parseCustomerErasureJournal(jsonl: string): CustomerErasureTombstone[] {
  return jsonl
    .split(/\r?\n/u)
    .filter((line) => line.trim().length > 0)
    .map((line) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        throw new CustomerDataRightsError(
          'CUSTOMER_ERASURE_INVALID',
          'Customer erasure journal contains invalid JSON.',
        );
      }
      if (
        typeof parsed !== 'object' ||
        parsed === null ||
        Array.isArray(parsed) ||
        Object.keys(parsed).sort().join(',') !== 'customerId,erasedAt,schemaVersion' ||
        !('schemaVersion' in parsed) ||
        parsed.schemaVersion !== 1 ||
        !('customerId' in parsed) ||
        typeof parsed.customerId !== 'string' ||
        !('erasedAt' in parsed) ||
        typeof parsed.erasedAt !== 'string'
      ) {
        throw new CustomerDataRightsError(
          'CUSTOMER_ERASURE_INVALID',
          'Customer erasure journal entry has an invalid shape.',
        );
      }
      const erasedAt = new Date(parsed.erasedAt);
      return reconstituteCustomerErasureTombstone({
        schemaVersion: 1,
        customerId: parsed.customerId,
        erasedAt,
      });
    });
}

export class ExportCustomerErasureJournal {
  constructor(private readonly repository: CustomerErasureJournalRepository) {}

  async execute(): Promise<string> {
    return serializeCustomerErasureJournal(await this.repository.listAppliedErasures());
  }
}

export class ReplayCustomerErasures {
  constructor(
    private readonly repository: CustomerErasureJournalRepository,
    private readonly newId: () => string,
  ) {}

  async execute(jsonl: string): Promise<CustomerErasureReplayResult[]> {
    const results: CustomerErasureReplayResult[] = [];
    for (const tombstone of parseCustomerErasureJournal(jsonl)) {
      results.push(
        await this.repository.replayErasure(tombstone, {
          requested: this.newId(),
          applied: this.newId(),
        }),
      );
    }
    return results;
  }
}

export class ResumePendingCustomerErasures {
  constructor(
    private readonly repository: CustomerErasureRecoveryRepository,
    private readonly identityProvider: CustomerIdentityErasurePort,
    private readonly newId: () => string,
  ) {}

  async execute(): Promise<ResumePendingCustomerErasuresResult> {
    const customerIds = await this.repository.listPendingCustomerErasureIds();
    let applied = 0;
    let failed = 0;

    for (const customerId of customerIds) {
      try {
        const result = await this.repository.resumePendingCustomerErasure(
          { customerId, appliedEventId: this.newId() },
          (identity) => this.identityProvider.eraseIdentity(identity.provider, identity.subject),
        );
        if (result === 'APPLIED') applied += 1;
      } catch {
        failed += 1;
      }
    }

    return {
      applied,
      pending: await this.repository.countPendingCustomerErasures(),
      failed,
    };
  }
}
