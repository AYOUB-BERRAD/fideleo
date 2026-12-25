import type { PlatformMerchant } from '@fideleo/contracts';

/**
 * Suivi d'activation des commerces (FID-93, lot B4). Calcul sur les données déjà lues par la
 * console (date d'inscription, clients actifs, dernier passage), sans aucune donnée de client.
 */
export type ActivationState = 'NEW' | 'NO_CUSTOMER' | 'ASLEEP' | 'ACTIVE';

const day = 24 * 60 * 60 * 1000;
/** Délai laissé à un nouveau commerce pour afficher son QR avant la première relance. */
export const activationGraceDays = 3;
/** Sans passage depuis ce nombre de jours, un commerce avec des clients est « endormi ». */
export const asleepAfterDays = 14;

export const activationLabels: Record<ActivationState, string> = {
  NEW: 'Nouveau',
  NO_CUSTOMER: 'Aucun client',
  ASLEEP: 'Sans passage',
  ACTIVE: 'Actif',
};

export function activationState(
  merchant: Pick<PlatformMerchant, 'createdAt' | 'activeMembers' | 'lastActivityAt'>,
  now: Date,
): ActivationState {
  const age = now.getTime() - new Date(merchant.createdAt).getTime();
  if (merchant.activeMembers === 0) return age < activationGraceDays * day ? 'NEW' : 'NO_CUSTOMER';
  const last = merchant.lastActivityAt ? new Date(merchant.lastActivityAt).getTime() : null;
  // Sans aucun passage, on compte depuis l'inscription : un commerce ouvert ce matin n'est pas endormi.
  if (last === null && age < asleepAfterDays * day)
    return age < activationGraceDays * day ? 'NEW' : 'ACTIVE';
  return last === null || now.getTime() - last >= asleepAfterDays * day ? 'ASLEEP' : 'ACTIVE';
}

/** Commerces à relancer : aucun client après le délai de grâce, ou plus aucun passage. */
export function needsActivation(state: ActivationState): boolean {
  return state === 'NO_CUSTOMER' || state === 'ASLEEP';
}

function shortDate(value: string): string {
  return new Intl.DateTimeFormat('fr-MA', { day: 'numeric', month: 'long' }).format(
    new Date(value),
  );
}

/** Message WhatsApp prérempli ; le superadmin choisit le contact dans WhatsApp. */
export function activationMessage(
  merchant: Pick<PlatformMerchant, 'tenantName' | 'lastActivityAt'>,
  state: ActivationState,
): string {
  if (state === 'ASLEEP')
    return `Bonjour, ici l'équipe Fideleo. Aucun passage n'a été enregistré chez ${merchant.tenantName}${
      merchant.lastActivityAt ? ` depuis le ${shortDate(merchant.lastActivityAt)}` : ''
    }. Pensez à scanner la carte de vos clients à chaque achat. Besoin d'aide ? Répondez à ce message.`;
  return `Bonjour, ici l'équipe Fideleo. La carte fidélité de ${merchant.tenantName} est prête, mais aucun client ne l'a encore rejointe. Imprimez l'affiche QR depuis votre espace (menu « Affiches QR ») et posez-la près de la caisse : vos clients scannent et c'est fait. Besoin d'aide ? Répondez à ce message.`;
}

export function activationWhatsappUrl(
  merchant: Pick<PlatformMerchant, 'tenantName' | 'lastActivityAt'>,
  state: ActivationState,
): string {
  return `https://wa.me/?text=${encodeURIComponent(activationMessage(merchant, state))}`;
}
