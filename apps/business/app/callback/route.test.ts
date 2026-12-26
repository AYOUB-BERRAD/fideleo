import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';

type Options = { onError: (input: { error: unknown; request: NextRequest }) => Response };
const { handleAuth } = vi.hoisted(() => ({ handleAuth: vi.fn((options: Options) => options) }));
vi.mock('@workos-inc/authkit-nextjs', () => ({ handleAuth }));

describe('Retour de connexion interrompu (FID-102)', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('mène à une page claire et ne journalise ni message ni adresse', async () => {
    vi.stubEnv('NEXT_PUBLIC_WORKOS_REDIRECT_URI', 'https://pro.example.test/callback');
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await import('./route');
    const response = handleAuth.mock.calls[0]![0].onError({
      error: new Error('client@example.test'),
      request: { nextUrl: new URL('http://localhost:3000/callback') } as NextRequest,
    });
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('https://pro.example.test/connexion/interrompue');
    expect(log.mock.calls.flat().join()).not.toContain('client@example.test');
    log.mockRestore();
  });
});
