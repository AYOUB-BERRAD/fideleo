import { describe, expect, it } from 'vitest';
import { validatePullRequestMetadata } from './check-pr-metadata.mjs';

describe('pull request metadata policy', () => {
  it('accepts a valid Fideleo Jira key and an applicable ADR', () => {
    expect(() =>
      validatePullRequestMetadata('Jira: FID-16\nConfluence: N/A\nADR: ADR-001'),
    ).not.toThrow();
  });

  it('accepts an explicit no-ADR declaration', () => {
    expect(() => validatePullRequestMetadata('Jira: FID-16\nADR: N/A')).not.toThrow();
  });

  it('rejects a missing Jira field', () => {
    expect(() => validatePullRequestMetadata('ADR: N/A')).toThrow('exactly one Jira: field');
  });

  it('rejects a malformed Jira key', () => {
    expect(() => validatePullRequestMetadata('Jira: FID16\nADR: N/A')).toThrow(
      'comma-separated FID issue keys',
    );
  });

  it('rejects a malformed ADR declaration', () => {
    expect(() => validatePullRequestMetadata('Jira: FID-16\nADR: none')).toThrow(
      'N/A or one or more comma-separated ADR identifiers',
    );
  });
});
