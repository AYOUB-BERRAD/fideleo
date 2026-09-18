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

  it('rejects adding a required request body to an operation without one', async () => {
    const baseline = await fixture('baseline');
    const candidate = structuredClone(baseline);
    delete baseline.paths['/widgets'].post.requestBody;

    expect(findBreakingChanges(baseline, candidate)).toContain(
      'POST /widgets: required request body was added.',
    );
  });

  it('accepts adding an optional request body to an operation without one', async () => {
    const baseline = await fixture('baseline');
    const candidate = structuredClone(baseline);
    delete baseline.paths['/widgets'].post.requestBody;
    candidate.paths['/widgets'].post.requestBody.required = false;

    expect(findBreakingChanges(baseline, candidate)).toEqual([]);
  });

  it('rejects changing an existing optional request body to required', async () => {
    const baseline = await fixture('baseline');
    const candidate = structuredClone(baseline);
    baseline.paths['/widgets'].post.requestBody.required = false;

    expect(findBreakingChanges(baseline, candidate)).toContain(
      'POST /widgets: optional request body became required.',
    );
  });

  it('rejects widening a response type and accepts the inverse narrowing', async () => {
    const baseline = await fixture('baseline');
    const candidate = structuredClone(baseline);
    candidate.components.schemas.Widget.properties.note.type = ['string', 'null'];

    expect(findBreakingChanges(baseline, candidate)).toContain(
      'POST /widgets response 201 application/json.note: response type widened incompatibly.',
    );
    expect(findBreakingChanges(candidate, baseline)).toEqual([]);
  });

  it('rejects adding a response enum value and accepts removing one', async () => {
    const baseline = await fixture('baseline');
    const candidate = structuredClone(baseline);
    candidate.components.schemas.Widget.properties.state.enum.push('ARCHIVED');

    expect(findBreakingChanges(baseline, candidate)).toContain(
      'POST /widgets response 201 application/json.state: response enum values were added.',
    );
    expect(findBreakingChanges(candidate, baseline)).toEqual([]);
  });

  it('accepts a declared problem code addition registered for the response status', () => {
    const baseline = problemContract(['EXISTING_CONFLICT'], {
      EXISTING_CONFLICT: [409],
    });
    const candidate = problemContract(
      ['EXISTING_CONFLICT', 'NEW_CONFLICT'],
      { EXISTING_CONFLICT: [409], NEW_CONFLICT: [409] },
      ['EXISTING_CONFLICT', 'NEW_CONFLICT'],
    );

    expect(findBreakingChanges(baseline, candidate)).toEqual([]);
  });

  it('rejects a declared problem code addition not registered for the response status', () => {
    const baseline = problemContract(['EXISTING_CONFLICT'], {
      EXISTING_CONFLICT: [409],
    });
    const candidate = problemContract(
      ['EXISTING_CONFLICT', 'NEW_CONFLICT'],
      { EXISTING_CONFLICT: [409], NEW_CONFLICT: [422] },
      ['EXISTING_CONFLICT', 'NEW_CONFLICT'],
    );

    expect(findBreakingChanges(baseline, candidate)).toContain(
      'POST /adjustments response 409 application/problem+json.code: response enum values were added.',
    );
  });

  it('accepts widening an input type and rejects the inverse narrowing', async () => {
    const baseline = await fixture('baseline');
    const candidate = structuredClone(baseline);
    candidate.components.schemas.WidgetInput.properties.tag.type = ['string', 'null'];

    expect(findBreakingChanges(baseline, candidate)).toEqual([]);
    expect(findBreakingChanges(candidate, baseline)).toContain(
      'POST /widgets request application/json.tag: type changed incompatibly.',
    );
  });

  it('accepts adding an input enum value and rejects the inverse reduction', async () => {
    const baseline = await fixture('baseline');
    const candidate = structuredClone(baseline);
    candidate.components.schemas.WidgetInput.properties.state.enum.push('ARCHIVED');

    expect(findBreakingChanges(baseline, candidate)).toEqual([]);
    expect(findBreakingChanges(candidate, baseline)).toContain(
      'POST /widgets request application/json.state: enum values were removed.',
    );
  });
});

function problemContract(codes, statuses, responseCodes = ['EXISTING_CONFLICT']) {
  return {
    openapi: '3.1.0',
    paths: {
      '/adjustments': {
        post: {
          responses: {
            409: {
              description: 'Conflict',
              'x-fideleo-error-codes': responseCodes,
              content: {
                'application/problem+json': {
                  schema: { $ref: '#/components/schemas/Problem' },
                },
              },
            },
          },
        },
      },
    },
    components: {
      schemas: {
        Problem: {
          type: 'object',
          properties: {
            code: { $ref: '#/components/schemas/ApiErrorCode' },
          },
        },
        ApiErrorCode: {
          type: 'string',
          enum: codes,
          'x-fideleo-statuses': statuses,
        },
      },
    },
  };
}
