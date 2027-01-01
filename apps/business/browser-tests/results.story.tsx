import type { OperationContext } from '../app/operations/operations-console';
import { ResultsPanel, type BusinessResultsView } from '../app/resultats/results-panel';

const owner: OperationContext = {
  tenantId: '10000000-0000-4000-8000-000000000001',
  tenantName: 'Café Atlas',
  staffMembershipId: '40000000-0000-4000-8000-000000000001',
  role: 'OWNER',
  stores: [
    {
      storeId: '20000000-0000-4000-8000-000000000001',
      storeName: 'Médina',
      canResolveQr: true,
      canEarn: true,
      canFulfill: true,
    },
  ],
};

declare global {
  interface Window {
    resultsRequests?: Array<{ storeId: string | null; from: string; to: string }>;
  }
}

/** Données de test du composant, jamais affichées comme réelles dans l'application. */
export function ResultsStory({
  role = 'OWNER',
  stores = 2,
  members = 12,
}: {
  role?: OperationContext['role'];
  stores?: number;
  members?: number;
}) {
  window.resultsRequests = [];
  return (
    <ResultsPanel
      today={() => '2026-12-17'}
      transport={{
        contexts: async () => ({ contexts: [{ ...owner, role }] }),
        analytics: async () => ({
          returnCohort: {
            from: '2026-10-18',
            to: '2026-11-16',
            windowDays: 30,
            members,
            returned: members / 4,
            rate: members ? 0.25 : null,
          },
          stores: ['Médina', '=Gueliz'].slice(0, stores).map((name, index) => ({
            storeId: `20000000-0000-4000-8000-00000000000${index + 1}`,
            name,
            visits: 30 - index * 18,
            activeMembers: 15 - index * 6,
            returningMembers: 6 - index * 4,
            returnRate: index ? 0.222 : 0.4,
            newMembers: 5 - index,
            rewardsFulfilled: 2 - index,
          })),
        }),
        results: async ({ storeId, from, to }): Promise<BusinessResultsView> => {
          window.resultsRequests?.push({ storeId, from, to });
          const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
          return {
            tenantId: owner.tenantId,
            storeId,
            from,
            to,
            timezone: 'Africa/Casablanca',
            visits: 42,
            activeMembers: 20,
            returningMembers: 7,
            returnRate: 0.35,
            newMembers: 9,
            rewardsFulfilled: 3,
            daily: Array.from({ length: days }, (_, index) => {
              const day = new Date(Date.parse(from) + index * 86_400_000)
                .toISOString()
                .slice(0, 10);
              return { day, visits: (index * 7) % 5, activeMembers: (index * 3) % 4 };
            }),
            asOf: '2026-12-17T10:00:00.000Z',
          };
        },
      }}
    />
  );
}
