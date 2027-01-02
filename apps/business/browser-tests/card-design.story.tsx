import type { WalletCardDesignRequest, WalletCardDesignResponse } from '@fideleo/contracts';
import { CardDesignPanel } from '../app/ma-carte/card-design-panel';
import type { OperationContext } from '../app/operations/operations-console';

const tenantId = '10000000-0000-4000-8000-000000000001';

declare global {
  interface Window {
    cardSaves?: Array<{ tenantId: string } & WalletCardDesignRequest>;
  }
}

/** Données de test du composant, jamais affichées comme réelles dans l'application. */
export function CardDesignStory({
  role = 'OWNER',
  failing = false,
}: {
  role?: OperationContext['role'];
  failing?: boolean;
}) {
  window.cardSaves = [];
  let state: WalletCardDesignResponse = {
    tenantId,
    merchantName: 'Café Atlas',
    version: 1,
    design: {
      cardColor: '#00838F',
      stampColor: '#FFD84D',
      font: 'MODERNE',
      pattern: 'VAGUES',
      stampIcon: 'ETOILE',
    },
    logoPngBase64: null,
    updatedAt: null,
  };
  return (
    <CardDesignPanel
      transport={{
        contexts: async () => ({
          contexts: [
            {
              tenantId,
              tenantName: 'Café Atlas',
              staffMembershipId: '40000000-0000-4000-8000-000000000001',
              role,
              stores: [],
            },
          ],
        }),
        read: async () => state,
        save: async (input) => {
          if (failing) throw new Error('Carte indisponible. Réessaie dans un instant.');
          window.cardSaves?.push(input);
          const { tenantId: _tenant, logoPngBase64 = state.logoPngBase64, ...design } = input;
          void _tenant;
          state = { ...state, design, logoPngBase64, version: state.version + 1 };
          return state;
        },
      }}
    />
  );
}
