export const RESEND_READINESS_CONTROL_CODES = [
  'DOMAIN_OWNERSHIP',
  'DOMAIN_VERIFICATION',
  'PROVIDER_ACCOUNTS_ISOLATED',
  'DKIM',
  'SPF_MAIL_FROM',
  'DMARC_ALIGNMENT',
  'TRACKING_DISABLED_BY_DEFAULT',
  'EMAIL_CONSENT',
  'VISIBLE_UNSUBSCRIBE',
  'LIST_UNSUBSCRIBE',
  'LIST_UNSUBSCRIBE_POST',
  'ONE_CLICK_POST_FLOW',
  'BOUNCE_SUPPRESSION',
  'COMPLAINT_SUPPRESSION',
  'TENANT_QUOTAS',
  'MEMBERSHIP_QUOTAS',
  'PROVIDER_RATE_LIMITS',
  'TIMEZONE_APPROVAL',
  'QUIET_HOURS',
  'BUDGET',
  'OVERAGE_CONTROL',
  'RETENTION',
  'DPA',
  'DATA_TRANSFERS',
  'APPROVED_TEST_RECIPIENTS',
  'UNKNOWN_MONITORING',
  'INCIDENT_RESPONSE',
  'IDEMPOTENCY_24H_WINDOW',
  'NO_BLIND_RESEND',
  'WEBHOOK_RAW_BODY_SIGNATURE',
  'WEBHOOK_REPLAY_PROTECTION',
  'WEBHOOK_DEDUPLICATION',
  'WEBHOOK_SECRET_VAULT_REFERENCE',
  'WEBHOOK_CALLBACK_PLAN',
  'WEBHOOK_TENANT_PROVENANCE',
  'WEBHOOK_RETRY_DURABILITY',
  'GLOBAL_KILL_SWITCH',
  'TENANT_PAUSE',
  'LEAST_PRIVILEGE_SERVICE_ACCOUNT',
  'ENVIRONMENT_SEPARATION',
  'HUMAN_APPROVAL',
  'DEPLOYMENT_PREPARED',
  'MARKETING_EMAILS_MODE',
  'PROVIDER_TERMS',
] as const;

export type ResendReadinessControlCode = (typeof RESEND_READINESS_CONTROL_CODES)[number];
export type ResendReadinessSeverity = 'BLOCKED' | 'ACTION_REQUIRED' | 'REVIEW_REQUIRED';
export type ResendReadinessEnvironment = 'test' | 'staging' | 'production';

/**
 * References synthetic, non-sensitive evidence only. The offline evaluator cannot authenticate it.
 */
export interface ResendReadinessEvidenceDeclaration {
  kind: 'DECLARED';
  evidenceId: string;
}

export interface ResendActivationReadinessManifest {
  schemaVersion: 1;
  tenantRef: string;
  providerAccountTenantRef: string;
  deploymentEnvironment: ResendReadinessEnvironment;
  providerAccountEnvironment: ResendReadinessEnvironment;
  proposedDomain: string | null;
  fromDomain: string | null;
  replyToDomain: string | null;
  ianaTimezone: string | null;
  controls: Partial<Record<ResendReadinessControlCode, ResendReadinessEvidenceDeclaration>>;
}

export type ResendReadinessFindingCode =
  | 'RESEND_PROPOSED_DOMAIN_MISSING'
  | 'RESEND_FROM_DOMAIN_MISSING'
  | 'RESEND_REPLY_TO_DOMAIN_MISSING'
  | 'RESEND_FROM_DOMAIN_MISMATCH'
  | 'RESEND_REPLY_TO_DOMAIN_MISMATCH'
  | 'RESEND_PROVIDER_TENANT_MISMATCH'
  | 'RESEND_PROVIDER_ENVIRONMENT_MISMATCH'
  | 'RESEND_TIMEZONE_MISSING'
  | `RESEND_${ResendReadinessControlCode}_MISSING`
  | 'RESEND_AUTHENTICATED_EXTERNAL_REVIEW_REQUIRED';

export interface ResendReadinessFinding {
  code: ResendReadinessFindingCode;
  severity: ResendReadinessSeverity;
  reason: string;
  evidenceIds: string[];
}

export interface ResendActivationReadinessReport {
  reportVersion: 'FID-50-B2A-v1';
  scope: 'OFFLINE_DECLARATIVE_ONLY';
  status: ResendReadinessSeverity;
  readyForLive: false;
  staticChecksPassed: boolean;
  findings: ResendReadinessFinding[];
}

export class ResendReadinessManifestError extends Error {
  constructor(
    readonly code:
      | 'RESEND_READINESS_SCHEMA_INVALID'
      | 'RESEND_READINESS_REFERENCE_INVALID'
      | 'RESEND_READINESS_DOMAIN_INVALID'
      | 'RESEND_READINESS_TIMEZONE_INVALID'
      | 'RESEND_READINESS_CONTROL_INVALID'
      | 'RESEND_READINESS_EVIDENCE_INVALID',
  ) {
    super(code);
    this.name = 'ResendReadinessManifestError';
  }
}

const controlCodeSet = new Set<string>(RESEND_READINESS_CONTROL_CODES);
const safeReference = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/;
const domainLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const actionRequiredControls = new Set<ResendReadinessControlCode>([
  'TRACKING_DISABLED_BY_DEFAULT',
  'PROVIDER_RATE_LIMITS',
  'RETENTION',
  'DATA_TRANSFERS',
  'APPROVED_TEST_RECIPIENTS',
  'UNKNOWN_MONITORING',
  'INCIDENT_RESPONSE',
  'IDEMPOTENCY_24H_WINDOW',
  'NO_BLIND_RESEND',
  'PROVIDER_TERMS',
]);

const controlReasons: Record<ResendReadinessControlCode, string> = {
  DOMAIN_OWNERSHIP: 'Domain ownership has no declared evidence.',
  DOMAIN_VERIFICATION: 'Provider domain verification has no declared evidence.',
  PROVIDER_ACCOUNTS_ISOLATED: 'Provider accounts are not declared isolated by environment.',
  DKIM: 'DKIM verification has no declared evidence.',
  SPF_MAIL_FROM: 'SPF and MAIL FROM verification has no declared evidence.',
  DMARC_ALIGNMENT: 'DMARC alignment has no declared evidence.',
  TRACKING_DISABLED_BY_DEFAULT: 'Tracking defaults have not been reviewed.',
  EMAIL_CONSENT: 'EMAIL consent enforcement has no declared evidence.',
  VISIBLE_UNSUBSCRIBE: 'A visible unsubscribe control has no declared evidence.',
  LIST_UNSUBSCRIBE: 'The List-Unsubscribe header has no declared evidence.',
  LIST_UNSUBSCRIBE_POST: 'The List-Unsubscribe-Post header has no declared evidence.',
  ONE_CLICK_POST_FLOW: 'The tenant-scoped one-click POST flow has not been specified.',
  BOUNCE_SUPPRESSION: 'BOUNCED recipient suppression has no declared evidence.',
  COMPLAINT_SUPPRESSION: 'COMPLAINED recipient suppression has no declared evidence.',
  TENANT_QUOTAS: 'Tenant quotas have not been explicitly approved.',
  MEMBERSHIP_QUOTAS: 'Membership quotas have not been explicitly approved.',
  PROVIDER_RATE_LIMITS: 'Provider rate limits have not been documented.',
  TIMEZONE_APPROVAL: 'The tenant IANA timezone has not been explicitly approved.',
  QUIET_HOURS: 'Quiet hours have not been explicitly approved.',
  BUDGET: 'The provider budget has not been explicitly approved.',
  OVERAGE_CONTROL: 'Provider overage controls have no declared evidence.',
  RETENTION: 'Provider and callback retention has not been reviewed.',
  DPA: 'The data processing agreement has not been reviewed.',
  DATA_TRANSFERS: 'Data residency and transfers have not been reviewed.',
  APPROVED_TEST_RECIPIENTS: 'Controlled test recipients have not been approved.',
  UNKNOWN_MONITORING: 'Stale UNKNOWN monitoring has not been specified.',
  INCIDENT_RESPONSE: 'Provider incident response has not been specified.',
  IDEMPOTENCY_24H_WINDOW: 'The provider 24-hour idempotency limit has not been accepted.',
  NO_BLIND_RESEND: 'The no-blind-resend rule has no declared evidence.',
  WEBHOOK_RAW_BODY_SIGNATURE: 'Raw-body webhook signature verification is not declared.',
  WEBHOOK_REPLAY_PROTECTION: 'Webhook replay protection is not declared.',
  WEBHOOK_DEDUPLICATION: 'Webhook event deduplication is not declared.',
  WEBHOOK_SECRET_VAULT_REFERENCE: 'A vault reference for the webhook secret is missing.',
  WEBHOOK_CALLBACK_PLAN: 'The authenticated callback ingestion plan is missing.',
  WEBHOOK_TENANT_PROVENANCE: 'Webhook tenant provenance is not declared.',
  WEBHOOK_RETRY_DURABILITY: 'Durable webhook retry handling is not declared.',
  GLOBAL_KILL_SWITCH: 'A global kill switch has not been specified.',
  TENANT_PAUSE: 'A tenant-scoped pause has not been specified.',
  LEAST_PRIVILEGE_SERVICE_ACCOUNT: 'A least-privilege service account is not declared.',
  ENVIRONMENT_SEPARATION: 'Test, staging and production separation is not declared.',
  HUMAN_APPROVAL: 'Human activation approval is missing.',
  DEPLOYMENT_PREPARED: 'Deployment preparation has no declared evidence.',
  MARKETING_EMAILS_MODE: 'Newsletter use of /emails and its conditions are unconfirmed.',
  PROVIDER_TERMS: 'Current provider terms and pricing have not been reviewed.',
};

function fail(code: ResendReadinessManifestError['code']): never {
  throw new ResendReadinessManifestError(code);
}

function assertSafeReference(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !safeReference.test(value))
    fail('RESEND_READINESS_REFERENCE_INVALID');
}

function validDomain(value: string): boolean {
  return (
    value.length <= 253 &&
    value.includes('.') &&
    value === value.toLowerCase() &&
    value.split('.').every((label) => domainLabel.test(label))
  );
}

function assertOptionalDomain(value: unknown): asserts value is string | null {
  if (value !== null && (typeof value !== 'string' || !validDomain(value)))
    fail('RESEND_READINESS_DOMAIN_INVALID');
}

function assertTimezone(value: unknown): asserts value is string | null {
  if (value === null) return;
  if (typeof value !== 'string' || value.length > 100 || /^[+-]/.test(value))
    fail('RESEND_READINESS_TIMEZONE_INVALID');
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format();
  } catch {
    fail('RESEND_READINESS_TIMEZONE_INVALID');
  }
}

function validateManifest(manifest: ResendActivationReadinessManifest): void {
  if (manifest.schemaVersion !== 1) fail('RESEND_READINESS_SCHEMA_INVALID');
  assertSafeReference(manifest.tenantRef);
  assertSafeReference(manifest.providerAccountTenantRef);
  if (!['test', 'staging', 'production'].includes(manifest.deploymentEnvironment))
    fail('RESEND_READINESS_SCHEMA_INVALID');
  if (!['test', 'staging', 'production'].includes(manifest.providerAccountEnvironment))
    fail('RESEND_READINESS_SCHEMA_INVALID');
  assertOptionalDomain(manifest.proposedDomain);
  assertOptionalDomain(manifest.fromDomain);
  assertOptionalDomain(manifest.replyToDomain);
  assertTimezone(manifest.ianaTimezone);
  if (typeof manifest.controls !== 'object' || manifest.controls === null)
    fail('RESEND_READINESS_CONTROL_INVALID');
  for (const [code, evidence] of Object.entries(manifest.controls as Record<string, unknown>)) {
    if (!controlCodeSet.has(code)) fail('RESEND_READINESS_CONTROL_INVALID');
    if (
      typeof evidence !== 'object' ||
      evidence === null ||
      (evidence as Record<string, unknown>).kind !== 'DECLARED'
    )
      fail('RESEND_READINESS_EVIDENCE_INVALID');
    assertSafeReference((evidence as Record<string, unknown>).evidenceId);
  }
}

/**
 * Non-sensitive, deterministic alias for a declared control's evidence.
 */
export function evidenceAlias(control: ResendReadinessControlCode): string {
  return `evidence:${control}`;
}

function issue(
  code: ResendReadinessFindingCode,
  severity: ResendReadinessSeverity,
  reason: string,
  evidenceIds: string[] = [],
): ResendReadinessFinding {
  return { code, severity, reason, evidenceIds: [...evidenceIds].sort() };
}

/**
 * Evaluates static consistency only. It performs no I/O and can never authorize live delivery.
 */
export function evaluateResendActivationReadiness(
  manifest: ResendActivationReadinessManifest,
): ResendActivationReadinessReport {
  validateManifest(manifest);
  const findings: ResendReadinessFinding[] = [];

  if (manifest.proposedDomain === null)
    findings.push(
      issue('RESEND_PROPOSED_DOMAIN_MISSING', 'BLOCKED', 'No sending domain has been proposed.'),
    );
  if (manifest.fromDomain === null)
    findings.push(
      issue('RESEND_FROM_DOMAIN_MISSING', 'BLOCKED', 'No From domain has been proposed.'),
    );
  if (manifest.replyToDomain === null)
    findings.push(
      issue('RESEND_REPLY_TO_DOMAIN_MISSING', 'BLOCKED', 'No Reply-To domain has been proposed.'),
    );
  if (
    manifest.proposedDomain !== null &&
    manifest.fromDomain !== null &&
    manifest.proposedDomain !== manifest.fromDomain
  )
    findings.push(
      issue(
        'RESEND_FROM_DOMAIN_MISMATCH',
        'BLOCKED',
        'The From domain does not match the proposed sending domain.',
      ),
    );
  if (
    manifest.proposedDomain !== null &&
    manifest.replyToDomain !== null &&
    manifest.proposedDomain !== manifest.replyToDomain
  )
    findings.push(
      issue(
        'RESEND_REPLY_TO_DOMAIN_MISMATCH',
        'BLOCKED',
        'The Reply-To domain does not match the proposed sending domain.',
      ),
    );
  if (manifest.tenantRef !== manifest.providerAccountTenantRef)
    findings.push(
      issue(
        'RESEND_PROVIDER_TENANT_MISMATCH',
        'BLOCKED',
        'The provider account is not assigned to the assessed tenant.',
      ),
    );
  if (manifest.deploymentEnvironment !== manifest.providerAccountEnvironment)
    findings.push(
      issue(
        'RESEND_PROVIDER_ENVIRONMENT_MISMATCH',
        'BLOCKED',
        'The provider account environment does not match the deployment environment.',
      ),
    );
  if (manifest.ianaTimezone === null)
    findings.push(
      issue('RESEND_TIMEZONE_MISSING', 'BLOCKED', 'No tenant IANA timezone has been proposed.'),
    );

  for (const control of RESEND_READINESS_CONTROL_CODES) {
    if (manifest.controls[control] === undefined)
      findings.push(
        issue(
          `RESEND_${control}_MISSING`,
          actionRequiredControls.has(control) ? 'ACTION_REQUIRED' : 'BLOCKED',
          controlReasons[control],
        ),
      );
  }

  // Caller-supplied evidenceId values are validated but never echoed: they may carry secrets,
  // provider keys or customer identifiers. The report only exposes deterministic internal
  // aliases derived from the closed control-code list.
  const evidenceIds = RESEND_READINESS_CONTROL_CODES.flatMap((control) =>
    manifest.controls[control] ? [evidenceAlias(control)] : [],
  );
  findings.push(
    issue(
      'RESEND_AUTHENTICATED_EXTERNAL_REVIEW_REQUIRED',
      'REVIEW_REQUIRED',
      'Declarations require authenticated external verification and an independent go-live approval.',
      evidenceIds,
    ),
  );

  const status: ResendReadinessSeverity = findings.some(({ severity }) => severity === 'BLOCKED')
    ? 'BLOCKED'
    : findings.some(({ severity }) => severity === 'ACTION_REQUIRED')
      ? 'ACTION_REQUIRED'
      : 'REVIEW_REQUIRED';
  return {
    reportVersion: 'FID-50-B2A-v1',
    scope: 'OFFLINE_DECLARATIVE_ONLY',
    status,
    readyForLive: false,
    staticChecksPassed: !findings.some(({ severity }) => severity !== 'REVIEW_REQUIRED'),
    findings,
  };
}
