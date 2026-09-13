import { describe, expect, it } from 'vitest';
import {
  assertTenantOperational,
  createTenant,
  normalizeTenantSlug,
  reconstituteTenant,
  suspendTenant,
} from './tenant';

const now = new Date('2026-09-13T10:00:00.000Z');

function tenant(id = '3623af8c-703c-4ab7-a769-81e7e4d92140') {
  return createTenant({
    id,
    name: 'Maison Délice',
    slug: ' Maison Délice ',
    locale: 'fr-FR',
    brandConfiguration: { primaryColor: '#123ABC' },
    now,
  });
}

describe('Tenant', () => {
  it('normalizes and validates a slug', () => {
    expect(normalizeTenantSlug(' Maison Délice ')).toBe('maison-delice');
    expect(() => normalizeTenantSlug('--')).toThrow('Tenant slug');
  });

  it('creates an active tenant and reconstitutes its status', () => {
    const created = tenant();
    expect(created.status).toBe('ACTIVE');
    expect(reconstituteTenant(created)).toEqual(created);

    const suspended = suspendTenant(created, new Date('2026-09-13T11:00:00.000Z'));
    expect(reconstituteTenant(suspended).status).toBe('SUSPENDED');
  });

  it('refuses operations for a suspended tenant without affecting another tenant', () => {
    const tenantA = suspendTenant(tenant(), new Date('2026-09-13T11:00:00.000Z'));
    const tenantB = tenant('3aa17a55-51dd-4ca3-ab9e-1ba49984ebac');

    expect(() => assertTenantOperational(tenantA)).toThrow('Tenant is not operational');
    expect(() => assertTenantOperational(tenantB)).not.toThrow();
  });
});
