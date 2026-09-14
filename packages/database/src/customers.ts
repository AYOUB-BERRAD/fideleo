import {
  reconstituteCustomer,
  type Customer,
  type CustomerRepository,
  type CustomerStatus,
} from '@fideleo/domain';
import type { Pool } from 'pg';

interface CustomerRow {
  id: string;
  provider: string;
  subject: string;
  verified_email: string;
  email_verified_at: Date;
  status: CustomerStatus;
  created_at: Date;
  updated_at: Date;
  closed_at: Date | null;
}

const customerColumns = `
  id, provider, subject, verified_email, email_verified_at,
  status, created_at, updated_at, closed_at`;

function toCustomer(row: CustomerRow): Customer {
  return reconstituteCustomer({
    id: row.id,
    provider: row.provider,
    subject: row.subject,
    verifiedEmail: row.verified_email,
    emailVerifiedAt: row.email_verified_at,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    closedAt: row.closed_at,
  });
}

export class PostgresCustomerRepository implements CustomerRepository {
  constructor(private readonly pool: Pool) {}

  async resolve(candidate: Customer): Promise<Customer> {
    const result = await this.pool.query<CustomerRow>(
      `INSERT INTO customer (
         id, provider, subject, verified_email, email_verified_at,
         status, created_at, updated_at, closed_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (provider, subject) DO UPDATE
       SET verified_email = CASE
             WHEN EXCLUDED.updated_at >= customer.updated_at
             THEN EXCLUDED.verified_email ELSE customer.verified_email END,
           email_verified_at = CASE
             WHEN EXCLUDED.updated_at >= customer.updated_at
             THEN EXCLUDED.email_verified_at ELSE customer.email_verified_at END,
           updated_at = GREATEST(customer.updated_at, EXCLUDED.updated_at)
       RETURNING ${customerColumns}`,
      [
        candidate.id,
        candidate.provider,
        candidate.subject,
        candidate.verifiedEmail,
        candidate.emailVerifiedAt,
        candidate.status,
        candidate.createdAt,
        candidate.updatedAt,
        candidate.closedAt,
      ],
    );
    return toCustomer(result.rows[0]!);
  }

  async findByExternalIdentity(provider: string, subject: string): Promise<Customer | null> {
    const result = await this.pool.query<CustomerRow>(
      `SELECT ${customerColumns} FROM customer WHERE provider = $1 AND subject = $2`,
      [provider, subject],
    );
    return result.rows[0] ? toCustomer(result.rows[0]) : null;
  }
}
