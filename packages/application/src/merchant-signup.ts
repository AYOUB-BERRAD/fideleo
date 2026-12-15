import {
  createStaffMembership,
  createStaffUser,
  createTenant,
  createTenantBusinessProfile,
  merchantSlugBase,
  STORE_TERMINAL_PROVIDER,
  StaffAccessError,
  type AuditEvent,
  type ExternalStaffIdentity,
  type MerchantSignupRepository,
  type PendingMerchantSignup,
  type Tenant,
  type TenantBusinessProfile,
} from '@fideleo/domain';

/** Couleur de marque par défaut d'une nouvelle enseigne : turquoise Essaouira. */
export const MERCHANT_SIGNUP_DEFAULT_PRIMARY_COLOR = '#00838F';
export const MERCHANT_SIGNUP_LOCALE = 'fr-MA';

export interface SignUpMerchantCommand {
  identity: ExternalStaffIdentity;
  businessName: string;
  activity: string;
  city: string;
  district?: string | null;
  whatsappPhone: string;
}

export interface SignUpMerchantDependencies {
  repository: MerchantSignupRepository;
  newId: () => string;
  now: () => Date;
  /** Suffixe aléatoire de 6 caractères [a-z0-9] qui rend l'identifiant d'enseigne unique. */
  slugSuffix: () => string;
}

export interface SignUpMerchantResult {
  tenant: Tenant;
  profile: TenantBusinessProfile;
  ownerMembershipId: string;
}

/**
 * FID-81 : une personne connectée crée son enseigne, devient Owner et enregistre le profil
 * commerce, dans une seule transaction. Le magasin, le programme et la récompense suivent le
 * parcours d'onboarding existant.
 */
export class SignUpMerchant {
  constructor(private readonly dependencies: SignUpMerchantDependencies) {}

  async execute(command: SignUpMerchantCommand, requestId: string): Promise<SignUpMerchantResult> {
    if (command.identity.provider === STORE_TERMINAL_PROVIDER) {
      throw new StaffAccessError('STAFF_ACCESS_DENIED', 'A store terminal cannot sign up.');
    }
    const now = this.dependencies.now();
    const tenantId = this.dependencies.newId();
    const { businessName, ...profile } = createTenantBusinessProfile({
      tenantId,
      businessName: command.businessName,
      activity: command.activity,
      city: command.city,
      district: command.district ?? null,
      whatsappPhone: command.whatsappPhone,
      now,
    });
    const suffix = this.dependencies.slugSuffix();
    if (!/^[a-z0-9]{6}$/u.test(suffix)) throw new Error('Slug suffix must be 6 [a-z0-9].');
    const tenant = createTenant({
      id: tenantId,
      name: businessName,
      slug: `${merchantSlugBase(businessName)}-${suffix}`,
      locale: MERCHANT_SIGNUP_LOCALE,
      brandConfiguration: { primaryColor: MERCHANT_SIGNUP_DEFAULT_PRIMARY_COLOR },
      now,
    });
    const candidate = createStaffUser({
      id: this.dependencies.newId(),
      ...command.identity,
      now,
    });

    return this.dependencies.repository.transaction(tenant.id, async (transaction) => {
      const user = await transaction.ensureStaffUser(candidate);
      if (user.status !== 'ACTIVE') {
        throw new StaffAccessError('STAFF_IDENTITY_REVOKED', 'Staff identity is revoked.');
      }
      const membership = createStaffMembership({
        id: this.dependencies.newId(),
        tenantId: tenant.id,
        staffUserId: user.id,
        role: 'OWNER',
        allStores: true,
        now,
      });
      const event: AuditEvent = {
        id: this.dependencies.newId(),
        tenantId: tenant.id,
        actorRef: `staff-membership:${membership.id}`,
        action: 'tenant.created',
        resourceType: 'tenant',
        resourceId: tenant.id,
        outcome: 'success',
        requestId,
        occurredAt: now,
        details: { status: tenant.status, source: 'merchant-signup', activity: profile.activity },
      };
      await transaction.insertTenant(tenant);
      await transaction.insertStaffMembership(membership);
      await transaction.insertBusinessProfile(profile);
      await transaction.appendAuditEvent(event);
      return { tenant, profile, ownerMembershipId: membership.id };
    });
  }
}

/** FID-81 : inscriptions à reprendre (enseigne créée, magasin pas encore créé). */
export class ListPendingMerchantSignups {
  constructor(private readonly repository: MerchantSignupRepository) {}

  execute(identity: ExternalStaffIdentity): Promise<readonly PendingMerchantSignup[]> {
    if (identity.provider === STORE_TERMINAL_PROVIDER) return Promise.resolve([]);
    return this.repository.listPending(identity);
  }
}
