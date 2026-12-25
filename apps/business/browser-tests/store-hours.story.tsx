import type { WeeklyHours } from '@fideleo/contracts';
import { StoreHoursPanel, type StoreHoursTransport } from '../app/horaires/store-hours-panel';

declare global {
  interface Window {
    storeHoursSaves?: unknown[];
  }
}

const closed: WeeklyHours = {
  monday: [],
  tuesday: [],
  wednesday: [],
  thursday: [],
  friday: [],
  saturday: [],
  sunday: [],
};

export function StoreHoursStory({ conflict = false }: { conflict?: boolean }) {
  const transport: StoreHoursTransport = {
    contexts: async () => ({
      contexts: [
        {
          tenantId: '10000000-0000-4000-8000-000000000001',
          tenantName: 'Café Atlas',
          staffMembershipId: '40000000-0000-4000-8000-000000000001',
          role: 'OWNER',
          stores: [
            {
              storeId: '20000000-0000-4000-8000-000000000001',
              storeName: 'Gauthier',
              canResolveQr: true,
              canEarn: true,
              canFulfill: true,
            },
          ],
        },
      ],
    }),
    read: async () => ({ hours: closed, version: '1' }),
    save: async (input) => {
      window.storeHoursSaves = [...(window.storeHoursSaves ?? []), input.hours];
      if (conflict) throw new Error('Ces horaires ont changé entre-temps. Rechargez la page.');
      return { hours: input.hours, version: '2' };
    },
  };
  return <StoreHoursPanel transport={transport} />;
}
