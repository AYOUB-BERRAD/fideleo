import { describe, expect, it } from 'vitest';
import {
  offlineVisitLimit,
  queueOfflineVisit,
  readOfflineVisits,
  replayOfflineVisits,
  writeOfflineVisits,
  type OfflineVisit,
  type ReplayTransport,
} from './offline-visits';

const code = `FDC1-${'A'.repeat(26)}`;
const other = `FDC1-${'B'.repeat(26)}`;
const target = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  storeId: '22222222-2222-4222-8222-222222222222',
};
const start = Date.parse('2026-12-20T10:00:00.000Z');

function queued(visits: OfflineVisit[], token: string, key: string, at: number): OfflineVisit[] {
  const outcome = queueOfflineVisit(visits, { ...target, token, operationKey: key }, at);
  if (outcome.kind !== 'QUEUED') throw new Error(outcome.reason);
  return outcome.visits;
}

describe('passages hors ligne', () => {
  it('garde seulement les cartes Wallet, sans doublon rapproché ni dépassement', () => {
    expect(
      queueOfflineVisit([], { ...target, token: 'qr-app-123', operationKey: 'k' }, start),
    ).toEqual({ kind: 'REFUSED', reason: 'NOT_WALLET_CARD' });
    const first = queued([], code.toLowerCase(), 'k1', start);
    expect(first[0]).toMatchObject({
      code,
      status: 'PENDING',
      scannedAt: '2026-12-20T10:00:00.000Z',
    });
    expect(
      queueOfflineVisit(first, { ...target, token: code, operationKey: 'k2' }, start + 60_000),
    ).toEqual({ kind: 'REFUSED', reason: 'DUPLICATE' });
    expect(queued(first, code, 'k3', start + 11 * 60_000)).toHaveLength(2);
    const full = Array.from({ length: offlineVisitLimit }, (_, index) => ({
      ...first[0]!,
      operationKey: `k-${index}`,
    }));
    expect(queueOfflineVisit(full, { ...target, token: other, operationKey: 'x' }, start)).toEqual({
      kind: 'REFUSED',
      reason: 'FULL',
    });
  });

  it('relit le stockage en écartant les entrées invalides', () => {
    const memory = new Map<string, string>();
    const storage = {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => void memory.set(key, value),
      removeItem: (key: string) => void memory.delete(key),
    };
    const visits = queued([], code, 'k1', start);
    writeOfflineVisits(storage, [...visits, { bad: true } as unknown as OfflineVisit]);
    expect(readOfflineVisits(storage)).toEqual(visits);
    writeOfflineVisits(storage, []);
    expect(memory.size).toBe(0);
    memory.set('fideleo.operations.offline-visits.v1', '{');
    expect(readOfflineVisits(storage)).toEqual([]);
  });

  it('envoie avec la clé et l’heure du scan, arrête sur coupure, marque les refus', async () => {
    let visits = queued([], code, 'k1', start);
    visits = queued(visits, other, 'k2', start + 1000);
    visits = queued(visits, `FDC1-${'C'.repeat(26)}`, 'k3', start + 2000);
    const recorded: unknown[] = [];
    const transport: ReplayTransport = {
      resolve: async ({ token }) => {
        if (token === other) throw { status: 400, code: 'QR_TOKEN_INVALID' };
        if (token.startsWith('FDC1-C')) throw new TypeError('offline');
        return { status: 'MEMBERSHIP_FOUND', membershipId: 'm1', membershipStatus: 'ACTIVE' };
      },
      record: async (input) => void recorded.push(input),
    };
    const result = await replayOfflineVisits(visits, transport, start + 5000, (error) =>
      error instanceof TypeError ? null : (error as { status: number; code: string }),
    );
    expect(result.sent).toBe(1);
    expect(result.interrupted).toBe(true);
    expect(recorded).toEqual([
      { ...target, membershipId: 'm1', operationKey: 'k1', occurredAt: '2026-12-20T10:00:00.000Z' },
    ]);
    expect(result.visits.map((visit) => [visit.operationKey, visit.status])).toEqual([
      ['k2', 'FAILED'],
      ['k3', 'PENDING'],
    ]);
    expect(result.visits[0]!.failure).toContain('révoquée');
  });

  it('n’envoie plus un passage gardé depuis plus de 24 heures', async () => {
    const visits = queued([], code, 'k1', start);
    const transport: ReplayTransport = {
      resolve: async () => {
        throw new Error('ne doit pas être appelé');
      },
      record: async () => undefined,
    };
    const result = await replayOfflineVisits(visits, transport, start + 25 * 3600_000, () => null);
    expect(result.visits[0]).toMatchObject({ status: 'FAILED' });
    expect(result.visits[0]!.failure).toContain('24 heures');
  });
});
