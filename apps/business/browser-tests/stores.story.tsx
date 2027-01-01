import { StoresPanel } from '../app/magasins/stores-panel';
import type { OperationContext } from '../app/operations/operations-console';

declare global {
  interface Window {
    storeWrites?: unknown[];
  }
}

export function StoresStory({ role = 'OWNER' }: { role?: OperationContext['role'] }) {
  return (
    <div className="business-screen">
      <StoresPanel
        transport={{
          contexts: async () => ({
            contexts: [
              {
                tenantId: '10000000-0000-4000-8000-000000000001',
                tenantName: 'Café Atlas',
                staffMembershipId: '40000000-0000-4000-8000-000000000001',
                role,
                stores: [
                  {
                    storeId: '20000000-0000-4000-8000-000000000001',
                    storeName: 'Médina',
                    canResolveQr: true,
                    canEarn: true,
                    canFulfill: true,
                  },
                ],
              },
            ],
          }),
          add: async (input) => {
            window.storeWrites = [...(window.storeWrites ?? []), input];
            if (input.name === 'Refusé') throw new Error('Le commerce est suspendu.');
            return {
              storeId: '20000000-0000-4000-8000-000000000002',
              storeName: input.name,
              rewardsToSet: true,
            };
          },
          rename: async (input) => {
            window.storeWrites = [...(window.storeWrites ?? []), input];
            return { storeId: input.storeId, storeName: input.name };
          },
        }}
      />
    </div>
  );
}
