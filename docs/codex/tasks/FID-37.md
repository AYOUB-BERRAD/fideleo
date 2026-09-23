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
- Le grant est consommé par l'historique Redemption : l'index unique partiel commun à `RESERVED`
  et `FULFILLED` libère le droit après `CANCELLED|EXPIRED`, mais jamais après fulfillment.

## État implémenté

- Migration de livraison `0021_fid_37_store_fulfillment.sql`, modèles domain/application/database,
  endpoint Staff tenant/store, contrats/OpenAPI/client, affichage du code C09 et formulaire Staff.
- Le correctif `0022_fid_37_single_use_reward_grants.sql` empêche durablement une seconde
  réservation d'un grant honoré; C10 reçoit le booléen additif `consumed` et masque son action.
- `StaffAuthorization.authorize` exige `rewards.fulfill`, le scope magasin et une session active.
- Idempotence transport et unicité métier du terminal empêchent tout second ledger, stock ou event.
- Compatibilité OpenAPI v1 : le champ déprécié `status` garde son enum historique; le champ additif
  `redemptionState` porte l'état canonique et expose `FULFILLED` (placeholder terminal
  `status=EXPIRED` jusqu'à une future v2).

## Validation

- `pnpm install --frozen-lockfile` : réussi avec Node/pnpm du dépôt.
- Reproduction sur le schéma `0021` : après fulfillment, une nouvelle intention avec le même grant
  créait effectivement une seconde Redemption `RESERVED`; le test ciblé échouait sur cette mutation.
- PostgreSQL 18 et Redis 7 dédiés : migration vierge `0001` → `0022` réussie; second passage et
  statut `applied=[]`, `pending=[]`; upgrade isolé `0021` → `0022` réussi.
- Tests ciblés : 24/24 intégration PostgreSQL Redemption (fulfillment puis refus, réutilisation
  après cancellation/expiration, course fulfillment/réservation), 7/7 grants, 2/2 API/PostgreSQL,
  12/12 composant Customer et 1/1 upgrade `0021` → `0022` réussis.
- Les teardowns d'upgrade FID-36/FID-37 ferment désormais leurs pools, attendent de façon bornée
  la disparition des sessions puis ne forcent une terminaison qu'en secours. Dix processus
  indépendants sur les trois upgrades ont réussi, soit 30/30 tests, sans `57P01` non géré.
- `pnpm check` : 91 fichiers et 588 tests réussis. Cela inclut contrats/OpenAPI, client généré,
  tests C09 montés, action Staff, RLS/concurrence, secret scan, frontières, lint, typecheck et format.
  `pnpm build` : 12 tâches réussies.
- Deux générations du client sont identiques (SHA-256
  `92c89358cf7df6b937ebcf9b734fd6173bb6de0681b5e162d81c4b6c8238d56c`).
- CI de PR : à observer après push du SHA final.

## Risques et reprise

- Aucun scanner caméra/QR n'est ajouté : la saisie/copie du code est le parcours Staff minimal.
- Aucune remise offline, paiement, wallet ou transition post-fulfillment n'est dans FID-37.
