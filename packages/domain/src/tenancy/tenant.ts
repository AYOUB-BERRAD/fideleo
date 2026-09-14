const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const localePattern = /^[a-z]{2,3}(?:-[A-Z]{2})?$/u;
const hexColorPattern = /^#[0-9A-F]{6}$/u;

export const tenantStatuses = ['ACTIVE', 'SUSPENDED'] as const;
export type TenantStatus = (typeof tenantStatuses)[number];

export interface BrandConfiguration {
  primaryColor: string;
  secondaryColor?: string;
  logoUrl?: string;
}

export interface Tenant {
  id: string;
  name: string;
  slug: string;
  status: TenantStatus;
  locale: string;
  brandConfiguration: BrandConfiguration;
  createdAt: Date;
  updatedAt: Date;
  suspendedAt: Date | null;
}

export type TenantErrorCode =
  | 'TENANT_INVALID'
  | 'TENANT_NOT_FOUND'
  | 'TENANT_NOT_OPERATIONAL'
  | 'TENANT_SLUG_CONFLICT';

export class TenantError extends Error {
  constructor(
    readonly code: TenantErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'TenantError';
  }
}

function invalid(message: string): never {
  throw new TenantError('TENANT_INVALID', message);
}

export function normalizeTenantSlug(value: string): string {
  const normalized = value
    .trim()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .replace(/-{2,}/gu, '-');

  if (normalized.length < 3 || normalized.length > 63 || !slugPattern.test(normalized)) {
    return invalid('Tenant slug must contain 3 to 63 lowercase letters, digits, or hyphens.');
  }
  return normalized;
}

export function validateBrandConfiguration(value: BrandConfiguration): BrandConfiguration {
  const keys = Object.keys(value);
  if (keys.some((key) => !['primaryColor', 'secondaryColor', 'logoUrl'].includes(key))) {
    return invalid('Brand configuration contains an unsupported property.');
  }
  if (!hexColorPattern.test(value.primaryColor)) {
    return invalid('Brand primaryColor must be an uppercase six-digit hexadecimal color.');
  }
  if (value.secondaryColor !== undefined && !hexColorPattern.test(value.secondaryColor)) {
    return invalid('Brand secondaryColor must be an uppercase six-digit hexadecimal color.');
  }
  if (value.logoUrl !== undefined) {
    try {
      if (new URL(value.logoUrl).protocol !== 'https:') {
        return invalid('Brand logoUrl must use HTTPS.');
      }
    } catch {
      return invalid('Brand logoUrl must be a valid HTTPS URL.');
    }
  }
  return { ...value };
}

export interface NewTenant {
  id: string;
  name: string;
  slug: string;
  locale: string;
  brandConfiguration: BrandConfiguration;
  now: Date;
}

export function createTenant(input: NewTenant): Tenant {
  const name = input.name.trim();
  if (name.length < 1 || name.length > 120)
    invalid('Tenant name must contain 1 to 120 characters.');
  if (!localePattern.test(input.locale)) invalid('Tenant locale is invalid.');
  if (Number.isNaN(input.now.getTime())) invalid('Tenant timestamp is invalid.');

  return {
    id: input.id,
    name,
    slug: normalizeTenantSlug(input.slug),
    status: 'ACTIVE',
    locale: input.locale,
    brandConfiguration: validateBrandConfiguration(input.brandConfiguration),
    createdAt: new Date(input.now),
    updatedAt: new Date(input.now),
    suspendedAt: null,
  };
}

export function reconstituteTenant(tenant: Tenant): Tenant {
  if (!tenantStatuses.includes(tenant.status)) invalid('Stored tenant status is invalid.');
  const reconstructed = createTenant({
    id: tenant.id,
    name: tenant.name,
    slug: tenant.slug,
    locale: tenant.locale,
    brandConfiguration: tenant.brandConfiguration,
    now: tenant.createdAt,
  });
  if (Number.isNaN(tenant.updatedAt.getTime())) invalid('Stored tenant timestamp is invalid.');
  if (tenant.status === 'SUSPENDED' && !tenant.suspendedAt) {
    invalid('A suspended tenant must have a suspension timestamp.');
  }
  if (tenant.status === 'ACTIVE' && tenant.suspendedAt) {
    invalid('An active tenant cannot have a suspension timestamp.');
  }
  return {
    ...reconstructed,
    status: tenant.status,
    updatedAt: new Date(tenant.updatedAt),
    suspendedAt: tenant.suspendedAt ? new Date(tenant.suspendedAt) : null,
  };
}

export function suspendTenant(tenant: Tenant, now: Date): Tenant {
  if (tenant.status === 'SUSPENDED') return tenant;
  if (Number.isNaN(now.getTime()) || now < tenant.updatedAt)
    invalid('Suspension timestamp is invalid.');
  return { ...tenant, status: 'SUSPENDED', updatedAt: new Date(now), suspendedAt: new Date(now) };
}

export function assertTenantOperational(tenant: Tenant): void {
  if (tenant.status !== 'ACTIVE') {
    throw new TenantError('TENANT_NOT_OPERATIONAL', 'Tenant is not operational.');
  }
}

export interface AuditEvent {
  id: string;
  tenantId: string;
  actorRef: string;
  action: 'tenant.created' | 'tenant.suspended' | 'store.created' | 'store.updated';
  resourceType: 'tenant' | 'store';
  resourceId: string;
  outcome: 'success';
  requestId: string;
  occurredAt: Date;
  details: Record<string, unknown>;
}

export interface TenantTransaction {
  insertTenant(tenant: Tenant): Promise<void>;
  findTenantById(id: string, lock?: boolean): Promise<Tenant | null>;
  updateTenant(tenant: Tenant): Promise<void>;
  appendAuditEvent(event: AuditEvent): Promise<void>;
}

export interface TenantRepository {
  transaction<T>(
    tenantId: string,
    operation: (transaction: TenantTransaction) => Promise<T>,
  ): Promise<T>;
  findTenantById(id: string): Promise<Tenant | null>;
}
