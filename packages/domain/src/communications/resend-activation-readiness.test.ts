import { describe, expect, it, vi } from 'vitest';
import {
  RESEND_READINESS_CONTROL_CODES,
  ResendReadinessManifestError,
  evaluateResendActivationReadiness,
  type ResendActivationReadinessManifest,
  type ResendReadinessControlCode,
} from './resend-activation-readiness';

function completeControls(): ResendActivationReadinessManifest['controls'] {
  return Object.fromEntries(
    RESEND_READINESS_CONTROL_CODES.map((control, index) => [
      control,
      { kind: 'DECLARED', evidenceId: `evidence-${String(index + 1).padStart(2, '0')}` },
    ]),
  );
}

function manifest(
  overrides: Partial<ResendActivationReadinessManifest> = {},
): ResendActivationReadinessManifest {
  return {
    schemaVersion: 1,
    tenantRef: 'tenant-internal-1',
    providerAccountTenantRef: 'tenant-internal-1',
    deploymentEnvironment: 'staging',
    providerAccountEnvironment: 'staging',
    proposedDomain: 'news.example.test',
    fromDomain: 'news.example.test',
    replyToDomain: 'news.example.test',
    ianaTimezone: 'Africa/Nouakchott',
    controls: completeControls(),
    ...overrides,
  };
}

function withoutControls(
  ...missing: ResendReadinessControlCode[]
): ResendActivationReadinessManifest['controls'] {
  const controls = completeControls();
  for (const control of missing) delete controls[control];
  return controls;
}

function findingCodes(value: ResendActivationReadinessManifest): string[] {
  return evaluateResendActivationReadiness(value).findings.map(({ code }) => code);
}

describe('Resend activation readiness', () => {
  it('blocks an absent proposed domain', () => {
    const report = evaluateResendActivationReadiness(manifest({ proposedDomain: null }));
    expect(report.status).toBe('BLOCKED');
    expect(report.readyForLive).toBe(false);
    expect(findingCodes(manifest({ proposedDomain: null }))).toContain(
      'RESEND_PROPOSED_DOMAIN_MISSING',
    );
  });

  it('blocks From and Reply-To domains outside the proposed sending domain', () => {
    const codes = findingCodes(
      manifest({ fromDomain: 'outside.example.test', replyToDomain: 'reply.example.test' }),
    );
    expect(codes).toContain('RESEND_FROM_DOMAIN_MISMATCH');
    expect(codes).toContain('RESEND_REPLY_TO_DOMAIN_MISMATCH');
  });

  it('blocks a domain without a declared provider verification', () => {
    const report = evaluateResendActivationReadiness(
      manifest({ controls: withoutControls('DOMAIN_VERIFICATION') }),
    );
    expect(report.status).toBe('BLOCKED');
    expect(report.findings).toContainEqual(
      expect.objectContaining({ code: 'RESEND_DOMAIN_VERIFICATION_MISSING', severity: 'BLOCKED' }),
    );
  });

  it('blocks missing webhook secret handling and callback controls', () => {
    const codes = findingCodes(
      manifest({
        controls: withoutControls('WEBHOOK_SECRET_VAULT_REFERENCE', 'WEBHOOK_CALLBACK_PLAN'),
      }),
    );
    expect(codes).toEqual(
      expect.arrayContaining([
        'RESEND_WEBHOOK_SECRET_VAULT_REFERENCE_MISSING',
        'RESEND_WEBHOOK_CALLBACK_PLAN_MISSING',
      ]),
    );
  });

  it('blocks unapproved quotas or a missing timezone', () => {
    const report = evaluateResendActivationReadiness(
      manifest({
        ianaTimezone: null,
        controls: withoutControls('TENANT_QUOTAS', 'MEMBERSHIP_QUOTAS', 'TIMEZONE_APPROVAL'),
      }),
    );
    expect(report.status).toBe('BLOCKED');
    expect(report.findings.map(({ code }) => code)).toEqual(
      expect.arrayContaining([
        'RESEND_TIMEZONE_MISSING',
        'RESEND_TENANT_QUOTAS_MISSING',
        'RESEND_MEMBERSHIP_QUOTAS_MISSING',
        'RESEND_TIMEZONE_APPROVAL_MISSING',
      ]),
    );
  });

  it('blocks missing DPA, budget and opt-out declarations', () => {
    const report = evaluateResendActivationReadiness(
      manifest({
        controls: withoutControls('DPA', 'BUDGET', 'VISIBLE_UNSUBSCRIBE', 'LIST_UNSUBSCRIBE_POST'),
      }),
    );
    expect(report.status).toBe('BLOCKED');
    expect(report.findings.map(({ code }) => code)).toEqual(
      expect.arrayContaining([
        'RESEND_DPA_MISSING',
        'RESEND_BUDGET_MISSING',
        'RESEND_VISIBLE_UNSUBSCRIBE_MISSING',
        'RESEND_LIST_UNSUBSCRIBE_POST_MISSING',
      ]),
    );
  });

  it('blocks a provider account assigned to another tenant or environment', () => {
    const report = evaluateResendActivationReadiness(
      manifest({
        providerAccountTenantRef: 'tenant-internal-2',
        providerAccountEnvironment: 'test',
      }),
    );
    expect(report.status).toBe('BLOCKED');
    expect(report.findings.map(({ code }) => code)).toEqual(
      expect.arrayContaining([
        'RESEND_PROVIDER_TENANT_MISMATCH',
        'RESEND_PROVIDER_ENVIRONMENT_MISMATCH',
      ]),
    );
  });

  it('requires authenticated external review even when every declaration is present', () => {
    const network = vi.spyOn(globalThis, 'fetch');
    const report = evaluateResendActivationReadiness(manifest());
    expect(network).not.toHaveBeenCalled();
    network.mockRestore();
    expect(report).toMatchObject({
      reportVersion: 'FID-50-B2A-v1',
      scope: 'OFFLINE_DECLARATIVE_ONLY',
      status: 'REVIEW_REQUIRED',
      readyForLive: false,
      staticChecksPassed: true,
    });
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]).toMatchObject({
      code: 'RESEND_AUTHENTICATED_EXTERNAL_REVIEW_REQUIRED',
      severity: 'REVIEW_REQUIRED',
    });
  });

  it('rejects malformed domains, timezones, controls and evidence identifiers', () => {
    expect(() =>
      evaluateResendActivationReadiness(manifest({ proposedDomain: 'HTTPS://bad' })),
    ).toThrow(expect.objectContaining({ code: 'RESEND_READINESS_DOMAIN_INVALID' }));
    expect(() =>
      evaluateResendActivationReadiness(manifest({ ianaTimezone: 'Mars/Olympus' })),
    ).toThrow(expect.objectContaining({ code: 'RESEND_READINESS_TIMEZONE_INVALID' }));
    expect(() => evaluateResendActivationReadiness(manifest({ ianaTimezone: '+01:00' }))).toThrow(
      expect.objectContaining({ code: 'RESEND_READINESS_TIMEZONE_INVALID' }),
    );
    expect(() =>
      evaluateResendActivationReadiness(
        manifest({
          controls: { UNKNOWN_CONTROL: { kind: 'DECLARED', evidenceId: 'safe-id' } },
        } as never),
      ),
    ).toThrow(expect.objectContaining({ code: 'RESEND_READINESS_CONTROL_INVALID' }));
    expect(() =>
      evaluateResendActivationReadiness(
        manifest({
          controls: {
            DOMAIN_OWNERSHIP: { kind: 'DECLARED', evidenceId: 'customer@example.test' },
          },
        }),
      ),
    ).toThrow(expect.objectContaining({ code: 'RESEND_READINESS_REFERENCE_INVALID' }));
  });

  it('does not leak tenant, customer, provider or secret values in diagnostics', () => {
    const sensitive = {
      customerId: '7f6c9088-7d2b-4bdb-9c4d-e61b3ad3e5bb',
      providerKey: 'delivery:private-provider-key',
      webhookSecret: 'whsec_do-not-log',
      address: 'private-person@example.test',
      messageBody: 'private body',
    };
    const input = Object.assign(manifest({ proposedDomain: null }), sensitive);
    const serialized = JSON.stringify(evaluateResendActivationReadiness(input));
    expect(serialized).not.toContain(input.tenantRef);
    for (const value of Object.values(sensitive)) expect(serialized).not.toContain(value);

    let error: unknown;
    try {
      evaluateResendActivationReadiness(
        manifest({
          controls: {
            DOMAIN_OWNERSHIP: { kind: 'DECLARED', evidenceId: sensitive.address },
          },
        }),
      );
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ResendReadinessManifestError);
    expect(String(error)).not.toContain(sensitive.address);
  });
});
