import type { OperationContext } from '../app/operations/operations-console';
import { MerchantMessagesPanel, type MerchantMessages } from '../app/messages/messages-panel';

const owner: OperationContext = {
  tenantId: '10000000-0000-4000-8000-000000000001',
  tenantName: 'Café Atlas',
  staffMembershipId: '40000000-0000-4000-8000-000000000001',
  role: 'OWNER',
  stores: [],
};

declare global {
  interface Window {
    merchantMessageSends?: Array<{ tenantId: string; header: string; body: string }>;
  }
}

/** Données de test du composant, jamais affichées comme réelles dans l'application. */
export function MerchantMessagesStory({
  role = 'OWNER',
  audience = 12,
  nextAllowedAt = null,
}: {
  role?: OperationContext['role'];
  audience?: number;
  nextAllowedAt?: string | null;
}) {
  window.merchantMessageSends = [];
  let state: MerchantMessages = { tenantId: owner.tenantId, audience, nextAllowedAt, items: [] };
  return (
    <MerchantMessagesPanel
      transport={{
        contexts: async () => ({ contexts: [{ ...owner, role }] }),
        read: async () => state,
        send: async (input) => {
          window.merchantMessageSends?.push(input);
          state = {
            ...state,
            nextAllowedAt: '2026-12-26T10:00:00.000Z',
            items: [
              {
                id: '20000000-0000-4000-8000-000000000001',
                header: input.header,
                body: input.body,
                createdAt: '2026-12-19T10:00:00.000Z',
                recipients: audience,
                delivered: 0,
              },
            ],
          };
          return state;
        },
      }}
    />
  );
}
