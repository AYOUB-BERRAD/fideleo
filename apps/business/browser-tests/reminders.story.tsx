import type { OperationContext } from '../app/operations/operations-console';
import {
  RemindersPanel,
  type ReminderSettings,
  type WalletReminders,
} from '../app/relances/reminders-panel';

const owner: OperationContext = {
  tenantId: '10000000-0000-4000-8000-000000000001',
  tenantName: 'Café Atlas',
  staffMembershipId: '40000000-0000-4000-8000-000000000001',
  role: 'OWNER',
  stores: [],
};

declare global {
  interface Window {
    reminderSaves?: Array<{ tenantId: string } & ReminderSettings>;
  }
}

/** Données de test du composant, jamais affichées comme réelles dans l'application. */
export function RemindersStory({ role = 'OWNER' }: { role?: OperationContext['role'] }) {
  window.reminderSaves = [];
  let settings: ReminderSettings = {
    welcomeEnabled: true,
    rewardReadyEnabled: true,
    winbackEnabled: true,
    winbackDays: 30,
    birthdayEnabled: true,
  };
  const view = (): WalletReminders => ({
    tenantId: owner.tenantId,
    settings,
    previews: [
      {
        kind: 'WELCOME',
        header: 'Bienvenue chez Café Atlas',
        body: 'Votre carte est prête. Montrez-la à chaque passage pour cumuler vos tampons.',
      },
      {
        kind: 'REWARD_READY',
        header: 'Votre récompense est prête',
        body: 'Votre récompense vous attend chez Café Atlas. Donnez votre code de retrait au comptoir.',
      },
      {
        kind: 'WINBACK',
        header: 'Café Atlas pense à vous',
        body: 'Cela fait un moment ! Votre carte vous attend avec 6/10 tampons.',
      },
      {
        kind: 'BIRTHDAY',
        header: 'Joyeux anniversaire !',
        body: 'Toute l’équipe de Café Atlas vous souhaite un très joyeux anniversaire.',
      },
    ],
    sentLast30Days: { welcome: 12, rewardReady: 4, winback: 3, birthday: 1 },
  });
  return (
    <RemindersPanel
      transport={{
        contexts: async () => ({ contexts: [{ ...owner, role }] }),
        read: async () => view(),
        save: async ({ tenantId, ...next }) => {
          window.reminderSaves?.push({ tenantId, ...next });
          settings = next;
          return view();
        },
      }}
    />
  );
}
