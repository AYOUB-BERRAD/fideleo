import { beforeEach, describe, expect, it, vi } from 'vitest';

const { ownerApiRequest } = vi.hoisted(() => ({ ownerApiRequest: vi.fn() }));
vi.mock('../../../caisses/api/owner', () => ({ ownerApiRequest }));
import { POST as onboarding } from '../../../onboarding/api/[...segments]/route';
import { POST as engagement } from './route';

const context = (...segments: string[]) => ({ params: Promise.resolve({ segments }) });
const post = (body?: string) =>
  new Request('https://example.test/api?tenantId=t', { method: 'POST', body });

describe('actions forwarded to the API without a body (FID-99)', () => {
  beforeEach(() => {
    ownerApiRequest.mockReset().mockResolvedValue(new Response(null, { status: 200 }));
  });

  it.each([
    ['engagement', engagement],
    ['onboarding', onboarding],
  ])('%s never announces an empty JSON body, which the API refuses', async (_name, forward) => {
    await forward(post(), context('programs', 'p', 'preview'));
    const [, bare] = ownerApiRequest.mock.calls[0]!;
    expect(bare.body).toBeUndefined();
    expect(bare.headers).toEqual({ 'x-tenant-id': 't' });
    await forward(post('{"a":1}'), context('programs', 'p', 'preview'));
    const [, filled] = ownerApiRequest.mock.calls[1]!;
    expect(filled).toMatchObject({
      body: '{"a":1}',
      headers: { 'content-type': 'application/json' },
    });
  });
});
