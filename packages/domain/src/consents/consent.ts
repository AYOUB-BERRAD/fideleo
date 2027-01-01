export const consentChannels = ['EMAIL', 'WALLET'] as const;
export type ConsentChannel = (typeof consentChannels)[number];

export const consentDecisions = ['GRANTED', 'DENIED'] as const;
export type ConsentDecisionValue = (typeof consentDecisions)[number];

export const consentSources = ['CUSTOMER_APP'] as const;
export type ConsentSource = (typeof consentSources)[number];

export type ConsentErrorCode =
  | 'CONSENT_INVALID'
  | 'CONSENT_MEMBERSHIP_CLOSED'
  | 'CONSENT_NOT_FOUND'
  | 'CONSENT_POLICY_VERSION_MISMATCH';

export class ConsentError extends Error {
  constructor(
    readonly code: ConsentErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ConsentError';
  }
}

export interface ConsentPolicy {
  channel: ConsentChannel;
  version: string;
  text: string;
}

export interface ConsentDecision {
  id: string;
  tenantId: string;
  membershipId: string;
  channel: ConsentChannel;
  decision: ConsentDecisionValue;
  policyVersion: string;
  policyText: string;
  source: ConsentSource;
  decisionSequence: string;
  recordedAt: Date;
}

export type CurrentConsent = ConsentDecision;

export type RecordConsentResult =
  | { kind: 'RECORDED'; decision: ConsentDecision }
  | { kind: 'MEMBERSHIP_NOT_FOUND' }
  | { kind: 'MEMBERSHIP_CLOSED' }
  | { kind: 'CUSTOMER_CLOSED' };

export interface ConsentRepository {
  recordForCustomer(input: {
    id: string;
    customerId: string;
    membershipId: string;
    channel: ConsentChannel;
    decision: ConsentDecisionValue;
    policyVersion: string;
    policyText: string;
    source: ConsentSource;
  }): Promise<RecordConsentResult>;
  listCurrentForCustomer(
    customerId: string,
    membershipId: string,
  ): Promise<CurrentConsent[] | null>;
  findCurrentForTenant(
    tenantId: string,
    membershipId: string,
    channel: ConsentChannel,
  ): Promise<CurrentConsent | null>;
}

const policies: Record<ConsentChannel, ConsentPolicy> = {
  EMAIL: {
    channel: 'EMAIL',
    version: 'email-marketing-v1',
    text: 'J’accepte de recevoir par e-mail les communications marketing de ce commerçant.',
  },
  // FID-88 : messages du commerçant sur la carte Wallet (anniversaire, puis offres du lot A4).
  WALLET: {
    channel: 'WALLET',
    version: 'wallet-marketing-v1',
    text: 'J’accepte de recevoir sur ma carte Wallet les messages de ce commerçant, dont un message pour mon anniversaire.',
  },
};

/**
 * Traductions affichées au client (FID-90, ADR-022 ; darija : FID-106, ADR-024) : même portée que la politique d'origine,
 * mais une version distincte, pour que la preuve garde le texte réellement lu.
 */
const translatedPolicies: readonly ConsentPolicy[] = [
  {
    channel: 'WALLET',
    version: 'wallet-marketing-v1-ar',
    text: 'أوافق على تلقي رسائل هذا التاجر على بطاقتي في Wallet، ومنها رسالة بمناسبة عيد ميلادي.',
  },
  {
    channel: 'WALLET',
    version: 'wallet-marketing-v1-ary',
    text: 'كنقبل توصلني على الكارط ديالي فـ Wallet الميساجات ديال هاد المحل، ومنها ميساج فعيد الميلاد ديالي.',
  },
];

export function currentConsentPolicies(): ConsentPolicy[] {
  return consentChannels.map((channel) => ({ ...policies[channel] }));
}

export function currentConsentPolicy(
  channel: ConsentChannel,
  expectedVersion: string,
): ConsentPolicy {
  const policy = policies[channel];
  const translated = translatedPolicies.find(
    (candidate) => candidate.channel === channel && candidate.version === expectedVersion,
  );
  if (translated) return { ...translated };
  if (policy.version !== expectedVersion) {
    throw new ConsentError(
      'CONSENT_POLICY_VERSION_MISMATCH',
      'The presented marketing consent policy version is no longer current.',
    );
  }
  return policy;
}

function uuid(value: string, field: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value)) {
    throw new ConsentError('CONSENT_INVALID', `${field} must be a UUID.`);
  }
  return value;
}

export function reconstituteConsentDecision(value: ConsentDecision): ConsentDecision {
  if (!consentChannels.includes(value.channel)) {
    throw new ConsentError('CONSENT_INVALID', 'Stored consent channel is invalid.');
  }
  if (!consentDecisions.includes(value.decision)) {
    throw new ConsentError('CONSENT_INVALID', 'Stored consent decision is invalid.');
  }
  if (!consentSources.includes(value.source)) {
    throw new ConsentError('CONSENT_INVALID', 'Stored consent source is invalid.');
  }
  if (!/^[1-9]\d*$/u.test(value.decisionSequence)) {
    throw new ConsentError('CONSENT_INVALID', 'Stored consent sequence is invalid.');
  }
  if (
    value.policyVersion.trim() !== value.policyVersion ||
    value.policyVersion.length === 0 ||
    value.policyVersion.length > 100 ||
    value.policyText.trim() !== value.policyText ||
    value.policyText.length === 0 ||
    value.policyText.length > 10_000 ||
    Number.isNaN(value.recordedAt.getTime())
  ) {
    throw new ConsentError('CONSENT_INVALID', 'Stored consent audit data is invalid.');
  }
  return {
    ...value,
    id: uuid(value.id, 'Consent decision identifier'),
    tenantId: uuid(value.tenantId, 'Consent tenant identifier'),
    membershipId: uuid(value.membershipId, 'Consent Membership identifier'),
    recordedAt: new Date(value.recordedAt),
  };
}
