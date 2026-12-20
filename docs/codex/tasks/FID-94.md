# FID-94 — Caisse hors ligne (lot B6)

## Goal

Ne plus arrêter la caisse quand le réseau coupe : garder les passages faits avec la carte Wallet
et les envoyer au retour du réseau, sans jamais créditer hors ligne.

## Scope

- `app/operations/_lib/offline-visits.ts` : file des passages (FDC1 seulement, 100 au plus,
  24 h, pas de doublon du même client sous 10 minutes), relecture du stockage, envoi dans l'ordre
  (coupure = arrêt et reste gardé ; refus serveur = passage refusé avec message).
- Console d'opérations (`/caisse`, `/operations`) : bouton « Garder le passage hors ligne »,
  bloc « Passages hors ligne » (en attente, refusés, envoyer maintenant, effacer les refusés),
  magasin gardé si la revalidation échoue faute de réseau.
- Hors périmètre : récompenses hors ligne, QR de l'application, application installable.

## Dependencies

- Jira : FID-94. Plan du 16/12, lot B6. ADR-023 (accepté le 20/12). Aucun endpoint ni table : lecture de
  carte et enregistrement de visite existants, avec `Idempotency-Key` et `occurredAt`.

## Verification

- Tests unitaires de la file et de l'envoi ; composant navigateur (coupure, garde, doublon,
  retour du réseau, refus, effacement).
