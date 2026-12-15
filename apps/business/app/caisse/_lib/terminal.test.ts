import { afterEach, describe, expect, it, vi } from 'vitest';
import { POST as activationRoute } from '../api/activation/route';
import { POST as exitRoute } from '../api/sortie/route';
import {
  activateTerminal,
  activationTokenFromHash,
  isTerminalCredential,
  parseActivationInput,
  TERMINAL_COOKIE,
} from './terminal';

const token = 'A'.repeat(43);
const credential = `fdt_${'B'.repeat(43)}`;

function activation(body: unknown, origin = 'https://business.test'): Request {
  return new Request(`${origin}/caisse/api/activation`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('FID-80 store terminal web activation', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('accepts exactly one well-formed link token or code', () => {
    expect(parseActivationInput({ activationToken: token })).toEqual({ activationToken: token });
    expect(parseActivationInput({ activationCode: ' ab7k-2qx9 ' })).toEqual({
      activationCode: 'ab7k-2qx9',
    });
    for (const value of [
      null,
      [],
      {},
      { activationToken: 'short' },
      { activationCode: 'AB' },
      { activationCode: '<script>alert</script>' },
      { activationToken: token, activationCode: 'AB7K-2QX9' },
    ])
      expect(parseActivationInput(value)).toBeNull();
  });

  it('reads the link token from the URL fragment only', () => {
    expect(activationTokenFromHash(`#t=${token}`)).toBe(token);
    expect(activationTokenFromHash('#t=short')).toBeNull();
    expect(activationTokenFromHash('')).toBeNull();
    expect(isTerminalCredential(credential)).toBe(true);
    expect(isTerminalCredential(token)).toBe(false);
  });

  it('returns null on a refused activation and throws when the API is down', async () => {
    const refused = vi.fn(async () => new Response('{}', { status: 409 }));
    expect(await activateTerminal('https://api.test/v1', { activationToken: token }, refused)).toBe(
      null,
    );
    expect(refused).toHaveBeenCalledWith(
      'https://api.test/v1/terminal-activations',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ activationToken: token }) }),
    );
    const down = vi.fn(async () => new Response('{}', { status: 503 }));
    await expect(
      activateTerminal('https://api.test/v1', { activationCode: 'AB7K-2QX9' }, down),
    ).rejects.toThrow();
  });

  it('stores the credential in an httpOnly strict cookie and never returns it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              credential,
              label: 'Comptoir',
              tenantName: 'Café Atlas',
              storeName: 'Gauthier',
            }),
            { status: 200 },
          ),
      ),
    );
    const response = await activationRoute(activation({ activationCode: 'AB7K-2QX9' }));
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).not.toContain(credential);
    expect(JSON.parse(body)).toEqual({
      label: 'Comptoir',
      tenantName: 'Café Atlas',
      storeName: 'Gauthier',
    });
    const cookie = response.headers.get('set-cookie') ?? '';
    expect(cookie).toContain(`${TERMINAL_COOKIE}=${credential}`);
    expect(cookie).toMatch(/HttpOnly/iu);
    expect(cookie).toMatch(/SameSite=strict/iu);
    expect(cookie).toMatch(/Secure/iu);
  });

  it('answers refused and malformed activations without a cookie', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 409 })),
    );
    const refused = await activationRoute(activation({ activationToken: token }));
    expect(refused.status).toBe(409);
    expect(refused.headers.get('set-cookie')).toBeNull();
    const malformed = await activationRoute(activation({ nothing: true }));
    expect(malformed.status).toBe(422);
  });

  it('forgets the terminal on this device', () => {
    const response = exitRoute(
      new Request('https://business.test/caisse/api/sortie', { method: 'POST' }),
    );
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('https://business.test/caisse/activer');
    expect(response.headers.get('set-cookie')).toMatch(new RegExp(`${TERMINAL_COOKIE}=;`, 'u'));
  });
});
