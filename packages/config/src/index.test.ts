import { describe, expect, it } from 'vitest';
import { parseApiEnvironment } from './index';

const validEnvironment = {
  DATABASE_URL: 'postgresql://app:secret@localhost:5432/fideleo',
  REDIS_URL: 'redis://localhost:6379',
};

describe('parseApiEnvironment', () => {
  it('coerces bounded numeric values', () => {
    expect(parseApiEnvironment({ ...validEnvironment, PORT: '3100' }).PORT).toBe(3100);
  });

  it('rejects unsupported connection protocols', () => {
    expect(() =>
      parseApiEnvironment({ ...validEnvironment, DATABASE_URL: 'https://localhost/fideleo' }),
    ).toThrow();
  });
});
