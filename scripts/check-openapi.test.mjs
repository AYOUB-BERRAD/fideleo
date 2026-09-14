import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { assertOpenApiCompatible, findBreakingChanges } from './check-openapi.mjs';

async function fixture(name) {
  return JSON.parse(
    await readFile(new URL(`./fixtures/openapi/${name}.json`, import.meta.url), 'utf8'),
  );
}

describe('OpenAPI v1 semantic compatibility', () => {
  it('accepts additive compatible changes', async () => {
    const baseline = await fixture('baseline');
    const compatible = await fixture('compatible');

    expect(findBreakingChanges(baseline, compatible)).toEqual([]);
    expect(() => assertOpenApiCompatible(baseline, compatible)).not.toThrow();
  });

  it('rejects the breaking fixture with actionable reasons', async () => {
    const baseline = await fixture('baseline');
    const breaking = await fixture('breaking');
    const failures = findBreakingChanges(baseline, breaking);

    expect(failures).toEqual(
      expect.arrayContaining([
        expect.stringContaining('endpoint was removed'),
        expect.stringContaining('response status 400 was removed'),
        expect.stringContaining('property was removed'),
        expect.stringContaining('property became required'),
        expect.stringContaining('enum values were removed'),
        expect.stringContaining('format changed incompatibly'),
        expect.stringContaining('minLength increased'),
      ]),
    );
    expect(() => assertOpenApiCompatible(baseline, breaking)).toThrow(
      'Breaking OpenAPI v1 changes detected',
    );
  });

  it('rejects removal of an operation while its endpoint remains', async () => {
    const baseline = await fixture('baseline');
    const candidate = structuredClone(baseline);
    candidate.paths['/widgets/{widgetId}'].post = candidate.paths['/widgets'].post;
    delete candidate.paths['/widgets/{widgetId}'].get;

    expect(findBreakingChanges(baseline, candidate)).toContain(
      'GET /widgets/{widgetId}: operation was removed.',
    );
  });

  it('rejects a new required parameter', async () => {
    const baseline = await fixture('baseline');
    const candidate = structuredClone(baseline);
    candidate.paths['/widgets'].post.parameters = [
      { in: 'header', name: 'X-Required', required: true, schema: { type: 'string' } },
    ];

    expect(findBreakingChanges(baseline, candidate)).toContain(
      'POST /widgets parameter header:X-Required: required parameter added.',
    );
  });
});
