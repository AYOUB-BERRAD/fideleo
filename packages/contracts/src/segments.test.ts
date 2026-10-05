import { describe, it, expect } from 'vitest';
import { segmentDefinitionSchema, segmentPreviewQuerySchema, saveSegmentSchema } from './segments';
const store = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const definition = { version: 1, storeIds: null, rules: [] };
describe('FID-47 bounded typed DSL', () => {
  it('accepts an empty audience definition and canonicalizes stores/rules/values', () => {
    expect(segmentDefinitionSchema.parse(definition)).toEqual(definition);
    expect(
      segmentDefinitionSchema.parse({
        ...definition,
        storeIds: [store.toUpperCase()],
        rules: [
          { field: 'status', values: ['SUSPENDED', 'ACTIVE', 'ACTIVE'] },
          { field: 'consent', values: ['UNSET', 'DENIED'] },
        ],
      }),
    ).toEqual({
      ...definition,
      storeIds: [store],
      rules: [
        { field: 'consent', values: ['DENIED', 'UNSET'] },
        { field: 'status', values: ['ACTIVE', 'SUSPENDED'] },
      ],
    });
    expect(saveSegmentSchema.parse({ name: '  Dormants  ', definition }).name).toBe('Dormants');
  });
  it.each([
    { ...definition, sql: 'select * from customer' },
    { ...definition, storeIds: [] },
    { ...definition, storeIds: [store, store.toUpperCase()] },
    { ...definition, storeIds: Array(51).fill(store) },
    { ...definition, rules: [{ field: 'email', values: ['a@b.test'] }] },
    { ...definition, rules: [{ field: 'status', values: ['ACTIVE'], sql: 'true' }] },
    {
      ...definition,
      rules: [
        { field: 'status', values: ['ACTIVE'] },
        { field: 'status', values: ['CLOSED'] },
      ],
    },
    { ...definition, rules: [{ field: 'recency', days: 0, mode: 'WITHIN' }] },
    { ...definition, rules: [{ field: 'recency', days: 3651, mode: 'WITHIN' }] },
    { ...definition, rules: [{ field: 'frequency', days: 30, min: 2, max: 1 }] },
    { ...definition, rules: [{ field: 'frequency', days: 30.5, min: 0, max: 1 }] },
    {
      ...definition,
      rules: [{ field: 'joinedAt', from: '2026-02-01T00:00:00Z', to: '2026-01-01T00:00:00Z' }],
    },
    { ...definition, rules: [{ field: 'consent', values: ['UNKNOWN'] }] },
  ])('rejects SQL, untyped/duplicate filters and invalid bounds %#', (value) =>
    expect(segmentDefinitionSchema.safeParse(value).success).toBe(false),
  );
  it('normalizes accepted offsets and rejects invalid or unsupported instants', () => {
    expect(
      segmentDefinitionSchema.parse({
        ...definition,
        rules: [{ field: 'joinedAt', from: '2026-01-01T10:00:00+0200', to: '2026-01-01T10:00Z' }],
      }).rules,
    ).toEqual([
      { field: 'joinedAt', from: '2026-01-01T08:00:00.000Z', to: '2026-01-01T10:00:00.000Z' },
    ]);
    for (const from of [
      '2026-01-01T10:00:00+99:99',
      '2026-01-01T10:00:00+24:00',
      '0000-01-01T00:00:00Z',
      '9999-12-31T23:59:59-02:00',
    ])
      expect(
        segmentDefinitionSchema.safeParse({
          ...definition,
          rules: [{ field: 'joinedAt', from, to: '9999-12-31T23:59:59Z' }],
        }).success,
      ).toBe(false);
  });
  it('bounds preview pages/cursors and names', () => {
    for (const value of [
      { definition, limit: 51 },
      { definition, limit: 0 },
      { definition, cursor: 'x'.repeat(4097) },
      { definition, freeSql: 'true' },
    ])
      expect(segmentPreviewQuerySchema.safeParse(value).success).toBe(false);
    for (const name of ['', 'x'.repeat(81), 'Hidden\u200bname'])
      expect(saveSegmentSchema.safeParse({ name, definition }).success).toBe(false);
  });
});
