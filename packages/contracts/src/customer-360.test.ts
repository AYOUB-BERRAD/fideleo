import { describe, it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import {
  customer360ListQuerySchema,
  customer360PageQuerySchema,
  createCustomerNoteSchema,
  editCustomerNoteSchema,
} from './customer-360';

describe('FID-46 transport boundaries', () => {
  it('bounds list queries and excludes commands and global identities', () => {
    for (const value of [
      { limit: 51 },
      { limit: 0 },
      { limit: 'Infinity' },
      { search: 'a' },
      { search: 'a'.repeat(255) },
      { customerId: 'opaque' },
      { storeId: 'unsupported' },
      { cursor: 'a'.repeat(4097) },
    ])
      expect(customer360ListQuerySchema.safeParse(value).success).toBe(false);
    expect(customer360ListQuerySchema.parse({ search: '  user@example.test  ' })).toEqual({
      search: 'user@example.test',
      limit: 20,
    });
    expect(customer360PageQuerySchema.safeParse({ asOf: '2026-01-01' }).success).toBe(false);
  });
  it('rejects invisible, empty, oversized, unversioned and command-shaped notes', () => {
    for (const body of ['', '  ', 'a\nline', 'a\u0000', 'a\u200b', 'a'.repeat(2001)])
      expect(createCustomerNoteSchema.safeParse({ body }).success).toBe(false);
    expect(createCustomerNoteSchema.parse({ body: '  café  ' })).toEqual({ body: 'café' });
    expect(createCustomerNoteSchema.safeParse({ body: 'note', available: '100' }).success).toBe(
      false,
    );
    for (const expectedRevision of [0, 1.5, 2147483647, undefined])
      expect(editCustomerNoteSchema.safeParse({ body: 'note', expectedRevision }).success).toBe(
        false,
      );
  });
  it('keeps the existing Customer join and documents Staff-only CRM routes', async () => {
    const document = JSON.parse(
      await readFile(new URL('../openapi/v1.json', import.meta.url), 'utf8'),
    );
    const base = '/tenants/{tenantId}/memberships';
    expect(document.paths[base].post.operationId).toBe('joinTenantMembership');
    for (const path of [
      base,
      base + '/{membershipId}/customer-360',
      base + '/{membershipId}/timeline',
      base + '/{membershipId}/notes',
    ])
      expect(document.paths[path].get['x-fideleo-audience']).toBe('staff');
    expect(document.components.schemas.Customer360Profile.additionalProperties).toBe(false);
    expect(document.components.schemas.Customer360Profile.properties).not.toHaveProperty(
      'customerId',
    );
  });
});
