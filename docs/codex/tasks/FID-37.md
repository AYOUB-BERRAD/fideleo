# FID-37 — Validation d’avantage en magasin

## Périmètre et décisions

- US-024 confirme une `redemption` encore `RESERVED` depuis un Staff autorisé dans le magasin.
- ADR-007 est accepté : réservation durable dix minutes, PostgreSQL autoritatif, atomicité des
  unités et du stock, nonce à usage unique et aucune validation offline.
- Le nonce est généré par PostgreSQL à partir d'un UUID aléatoire, sans séparateurs (32 caractères),
  unique, stable et distinct de `redemption.id` et `intent_key`.
- L'ordre reste compte → lots/hold → stock → redemption. L'instant de décision est repris après le
  dernier verrou; à `now >= expires_at`, l'expiration gagne sans DEBIT.
- Une confirmation payante crée le DEBIT `redemption:<id>` et copie exactement les allocations de
  la hold vers `ledger_allocation`; elle ne relâche jamais la hold avant un débit FIFO générique.
- Le coût nul ne crée aucun DEBIT. `BOUNDED` décrémente réservé et restant; `UNLIMITED` décrémente
  seulement réservé. L'audit et `redemption.fulfilled` v1 sont atomiques avec la transition.

## État implémenté

- Migration unique `0021_fid_37_store_fulfillment.sql`, modèles domain/application/database,
  endpoint Staff tenant/store, contrats/OpenAPI/client, affichage du code C09 et formulaire Staff.
- `StaffAuthorization.authorize` exige `rewards.fulfill`, le scope magasin et une session active.
- Idempotence transport et unicité métier du terminal empêchent tout second ledger, stock ou event.
- Compatibilité OpenAPI v1 : le champ déprécié `status` garde son enum historique; le champ additif
  `redemptionState` porte l'état canonique et expose `FULFILLED` (placeholder terminal
  `status=EXPIRED` jusqu'à une future v2).

## Validation

- `pnpm install --frozen-lockfile` : réussi avec Node/pnpm du dépôt.
- PostgreSQL 18 et Redis 7 dédiés : migration vierge `0001` → `0021` réussie; second passage et
  statut `applied=[]`, `pending=[]`; upgrade isolé `0020` → `0021` réussi.
- Tests ciblés : 20/20 intégration PostgreSQL Redemption (dont concurrence fulfillment/expiration,
  coût zéro, rollback et lot expiré sous hold), 2/2 API réelle et 1/1 upgrade migration réussis.
- `pnpm check` : 90 fichiers et 582 tests réussis. Cela inclut contrats/OpenAPI, client généré,
  tests C09 montés, action Staff, RLS/concurrence, secret scan, frontières, lint, typecheck et format.
  `pnpm build` : 12 tâches réussies.
- Deux générations du client sont identiques (SHA-256
  `e3b7e3ae4707b891ed2c4b1197a45a72f6843fdde7dd29139b6887fef1b99653`).
- CI de PR : à observer après push du SHA final.

## Risques et reprise

- Aucun scanner caméra/QR n'est ajouté : la saisie/copie du code est le parcours Staff minimal.
- Aucune remise offline, paiement, wallet ou transition post-fulfillment n'est dans FID-37.
