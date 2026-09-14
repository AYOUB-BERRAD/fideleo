import {
  createCustomer,
  type Customer,
  type CustomerRepository,
  type VerifiedCustomerIdentity,
} from '@fideleo/domain';

export interface ResolveCustomerIdentityDependencies {
  repository: CustomerRepository;
  newId: () => string;
  now: () => Date;
}

export class ResolveCustomerIdentity {
  constructor(private readonly dependencies: ResolveCustomerIdentityDependencies) {}

  execute(identity: VerifiedCustomerIdentity): Promise<Customer> {
    return this.dependencies.repository.resolve(
      createCustomer({
        id: this.dependencies.newId(),
        identity,
        now: this.dependencies.now(),
      }),
    );
  }
}
