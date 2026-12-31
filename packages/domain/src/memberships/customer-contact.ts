/**
 * Contact importé par le commerçant pour l'inviter à rejoindre la carte (FID-107, ADR-025). Ce
 * n'est ni un Customer, ni une Membership, ni un consentement.
 */
export type CustomerContactStatus = 'PENDING' | 'INVITED' | 'OPTED_OUT';

/** Durée de conservation d'un contact importé. */
export const customerContactRetentionDays = 90;
/** Contacts gardés au plus par commerce, oppositions non comprises. */
export const customerContactLimit = 5_000;

export interface CustomerContactRecord {
  id: string;
  name: string | null;
  phone: string;
  status: CustomerContactStatus;
  importedAt: Date;
  invitedAt: Date | null;
  expiresAt: Date | null;
}

export interface CustomerContactPage {
  counts: { pending: number; invited: number; optedOut: number };
  items: CustomerContactRecord[];
  nextCursor: string | null;
}

export type ImportCustomerContactsResult =
  | { status: 'IMPORTED'; added: number; alreadyKnown: number; optedOut: number }
  | { status: 'LIMIT_REACHED' };

export interface CustomerContactRepository {
  list(input: {
    tenantId: string;
    status: CustomerContactStatus;
    cursor: string | null;
    limit: number;
    now: Date;
  }): Promise<CustomerContactPage>;
  import(input: {
    id: string;
    tenantId: string;
    staffMembershipId: string;
    attestationVersion: string;
    contacts: { name: string | null; phone: string }[];
    now: Date;
    expiresAt: Date;
    limit: number;
  }): Promise<ImportCustomerContactsResult>;
  /** null : contact inconnu, expiré ou déjà opposé. */
  setStatus(input: {
    tenantId: string;
    contactId: string;
    status: CustomerContactStatus;
    now: Date;
  }): Promise<CustomerContactRecord | null>;
  remove(input: { tenantId: string; contactId: string }): Promise<boolean>;
  /** Supprime tous les contacts du commerce, sauf les oppositions. */
  clear(tenantId: string): Promise<void>;
}

export interface CustomerContactPurger {
  purgeExpired(input: { now: Date; limit: number }): Promise<number>;
}
