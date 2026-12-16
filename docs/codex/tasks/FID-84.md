# FID-84 — Notification à proximité du magasin (lot A3)

## Goal

Rattraper Fidelix et Trohet : la carte Wallet du client déclenche une notification quand il passe
près d'un magasin du commerce.

## Scope

- In scope : positions des magasins actifs sur l'objet Google Wallet (`merchantLocations`, max 10),
  lecture des coordonnées de l'annuaire (FID-73), resynchronisation des cartes quand elles changent.
- Explicitly out of scope : Apple Wallet (A1, Passinstance), saisie des coordonnées pendant
  l'inscription, texte de notification personnalisé (fixé par Google).

## Dependencies

- Jira : FID-84.
- ADRs : ADR-014 (accepté) + avenant §7 accepté par ayoub le 16/12.
- Existing modules : `packages/domain/src/wallet/loyalty-card.ts`,
  `packages/application/src/google-wallet/card-provider.ts`, `packages/database/src/wallet-card-sync.ts`.

## Durable decisions

- Les coordonnées viennent de `directory_store_publication` (publiées ou non) ; magasins ACTIVE
  seulement ; ordre de création ; 10 au plus ; arrondi 6 décimales, sans doublon.
- `merchantLocations` est toujours envoyé sur l'objet, même vide, pour effacer un magasin retiré.
- Fideleo ne lit jamais la position du client.

## Current state

- Migration 0055 : `fideleo_wallet_card_store_locations(uuid)` (SECURITY DEFINER, contexte Tenant,
  fideleo_app seulement), `fideleo_mark_tenant_wallet_card_syncs_dirty(uuid)`, déclencheurs sur
  `directory_store_publication` (coordonnées) et `store` (statut).
- Remaining : rien pour Google. Apple : reprendre `storeLocations` dans l'adaptateur Passinstance.

## Verification

- Tests : domaine (positions), adaptateur Google, intégration PostgreSQL de la file de synchronisation.

## Risks / deferred work

- Google ne déclenche la notification que si le client a activé la localisation précise et les
  notifications Google Wallet ; aucune garantie de délivrance.
- Un changement de coordonnées remet en file toutes les cartes du commerce (rare, borné par la file).

## Handoff

- Next exact step : merge après validation d'ayoub, puis lot A7 (code à 4 chiffres en caisse).
