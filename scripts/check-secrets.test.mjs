import { describe, expect, it } from 'vitest';
import { findPotentialSecrets } from './check-secrets.mjs';

describe('tracked-file secret policy', () => {
  it('rejects a safely constructed fake token without exposing it in findings', () => {
    const fakeToken = ['ghp_', 'A'.repeat(36)].join('');
    const findings = findPotentialSecrets(`token = "${fakeToken}"`);

    expect(findings).toEqual(
      expect.arrayContaining([expect.objectContaining({ detector: 'github-token', line: 1 })]),
    );
    expect(JSON.stringify(findings)).not.toContain(fakeToken);
  });

  it('accepts documented local-development credentials', () => {
    expect(findPotentialSecrets('POSTGRES_PASSWORD: local_owner_only')).toEqual([]);
    expect(findPotentialSecrets('password=local_dev_only')).toEqual([]);
  });

  it('accepts documented AuthKit placeholders', () => {
    expect(findPotentialSecrets('WORKOS_API_KEY=sk_example_local_only')).toEqual([]);
    expect(
      findPotentialSecrets('WORKOS_COOKIE_PASSWORD=replace-with-at-least-32-characters'),
    ).toEqual([]);
  });

  it('reports credential assignments without retaining their values', () => {
    const fakeCredential = ['obviously-fake-', 'Z'.repeat(24)].join('');
    const findings = findPotentialSecrets(`client_secret: ${fakeCredential}`);

    expect(findings).toEqual([{ detector: 'credential-assignment', line: 1 }]);
    expect(JSON.stringify(findings)).not.toContain(fakeCredential);
  });
});
