/** Phrase au caissier après un refus certain du serveur, ou `null` si le résultat est incertain. */
export function visitRefusalMessage(status: number, code: string): string | null {
  switch (code) {
    case 'ACTIVITY_VISIT_TOO_SOON':
      return 'Passage déjà enregistré pour ce client il y a moins de 10 minutes. Rien n’a été ajouté.';
    case 'ACTIVITY_MEMBERSHIP_NOT_ELIGIBLE':
      return 'La fidélité de ce client n’est pas active : aucun passage ajouté.';
    case 'STORE_NOT_OPERATIONAL':
      return 'Ce magasin n’est pas ouvert dans Fideleo : aucun passage ajouté.';
    case 'PROGRAM_VERSION_NOT_AVAILABLE':
      return 'Aucun programme de fidélité n’est publié : aucun passage ajouté.';
    case 'SESSION_EXPIRED':
      return 'Votre session a expiré. Rechargez la page, reconnectez-vous puis scannez de nouveau.';
  }
  if (status === 401 || status === 403)
    return 'Accès retiré pour ce magasin : aucun passage ajouté.';
  if (status >= 400 && status < 500 && status !== 429)
    return 'Passage refusé. Scannez de nouveau la carte du client.';
  return null;
}

/** Même règle pour la remise d'une récompense avec le code de l'application. */
export function fulfillmentRefusalMessage(status: number, code: string): string | null {
  if (code === 'SESSION_EXPIRED')
    return 'Votre session a expiré. Rechargez la page, reconnectez-vous puis réessayez.';
  if (status === 401 || status === 403)
    return 'Accès retiré pour ce magasin : récompense non remise.';
  if (status >= 400 && status < 500 && status !== 429)
    return 'Code refusé : récompense non remise. Demandez un nouveau code au client.';
  return null;
}
