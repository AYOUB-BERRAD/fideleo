export type FideleoDeepLink =
  | { kind: 'HOME' }
  | { kind: 'PROFILE' }
  | { kind: 'NOTIFICATIONS' }
  | { kind: 'DISCOVER'; tenantId: string }
  | { kind: 'LOYALTY'; membershipId: string }
  | { kind: 'INVALID' };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export function parseFideleoDeepLink(value: string): FideleoDeepLink {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { kind: 'INVALID' };
  }
  if (parsed.protocol !== 'fideleo:' || parsed.username || parsed.password || parsed.port) {
    return { kind: 'INVALID' };
  }
  const segments = [parsed.hostname, ...parsed.pathname.split('/').filter(Boolean)];
  if (parsed.search || parsed.hash) return { kind: 'INVALID' };
  if (segments.length === 1 && segments[0] === 'home') return { kind: 'HOME' };
  if (segments.length === 1 && segments[0] === 'profile') return { kind: 'PROFILE' };
  if (segments.length === 1 && segments[0] === 'notifications') return { kind: 'NOTIFICATIONS' };
  if (segments.length === 2 && segments[0] === 'discover' && uuid.test(segments[1]!))
    return { kind: 'DISCOVER', tenantId: segments[1]!.toLowerCase() };
  if (segments.length === 2 && segments[0] === 'loyalty' && uuid.test(segments[1]!)) {
    return { kind: 'LOYALTY', membershipId: segments[1]! };
  }
  return { kind: 'INVALID' };
}
