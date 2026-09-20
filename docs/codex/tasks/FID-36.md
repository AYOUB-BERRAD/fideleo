# FID-36 — Réservation et libération atomiques

## Périmètre

FID-36 livre la réservation Customer d'une RewardVersion dans un magasin, sa lecture, son
annulation et son expiration durable. Une réservation engage dans une seule transaction PostgreSQL
les unités via `loyalty_hold`, une unité de `reward_store_stock.reserved_quantity`, la ligne
`redemption`, l'audit, l'idempotence et l'outbox. Les transitions livrées sont uniquement
`RESERVED -> CANCELLED|EXPIRED`.

FID-37 reste propriétaire de la confirmation Staff, du nonce/code de remise et du DEBIT de
consommation. Une référence FID-36 n'est pas un code de remise. FID-36 ne crée aucun grant.

## Décisions et invariants

- Migration : `0019_fid_36_atomic_redemptions.sql`; 0001 à 0018 restent immuables.
- TTL : `expires_at = reserved_at + 10 minutes`, instants serveur normalisés à la milliseconde
  exposée par JSON; invalide dès `now >= expires_at`.
- Ordre : compte, Reward/RewardVersion et grant éventuel, lots/hold FIFO, magasin, stock,
  redemption. Le poller réclame d'abord le compte et ne verrouille jamais un stock avant un compte;
  le coeur reste donc compte -> lots/holds -> stock -> redemption.
- Le coût, l'unité, le compte, le tenant et l'échéance sont dérivés côté serveur. Les bigint restent
  des chaînes décimales aux frontières JSON.
- Coût positif : une hold FIFO existante porte exactement le coût et la même échéance. Coût zéro :
  aucune hold; la dette reste néanmoins bloquante et le stock est engagé.
- Stock BOUNDED : réservation refusée lorsque `reserved_quantity >= remaining_quantity`.
  UNLIMITED conserve `remaining_quantity=NULL` mais suit aussi `reserved_quantity`.
- Une intention durable est unique par tenant/Membership; son contenu ne peut changer. Le replay
  relit l'état actuel sans prolonger le TTL. Un index partiel empêche deux réservations actives du
  même grant.
- La libération terminale change la redemption, la hold éventuelle et le stock une seule fois. Un
  trigger étroit coordonne aussi les expirations provenant des chemins FID-33; la libération
  générique d'une hold liée à une redemption active est refusée.
- Événements : `redemption.reserved|cancelled|expired` v1, payload non-PII. PostgreSQL fait foi;
  Redis n'est que le transport de l'outbox existante.
- RLS forcée et FK composites tenant-safe; aucun INSERT/UPDATE/DELETE/TRUNCATE runtime brut.

## État implémenté

- Modèle/domain/application/database `Redemption`, gateway idempotente et fonctions SQL étroites.
- API Customer POST/list/detail/cancellation sous `/v1/me/memberships/{membershipId}/redemptions`.
- Poller worker PostgreSQL-first, batch borné et claim de comptes `SKIP LOCKED`.
- C09 intégré dans la FlatList Customer, entrées depuis C08 et depuis un grant C10, intention stable
  après réponse perdue, lecture serveur, pagination et annulation.
- Contrats Zod, OpenAPI canonique et client généré.

## Validation

- Tests ciblés contrats/worker/API/C09 : 4 fichiers et 14 tests réussis le 20 septembre 2026.
- Intégration PostgreSQL FID-36 : 6 tests réussis, dont stock 1/deux Customers, même compte/deux
  magasins, douze replays d'intention, concurrence sur un grant, frontière exacte d'expiration,
  annulation/libération unique et rollback injecté après les écritures métier.
- `pnpm check` CI : 87 fichiers et 555 tests réussis. Secrets, frontières d'architecture,
  contrats, compatibilité OpenAPI contre `origin/main`, lint, typecheck et format sont verts.
- Migration PostgreSQL 18 vierge 0001 -> 0019 : réussie. Deuxième migration et statut :
  `applied=[]`, `pending=[]`. L'upgrade et les migrations historiques FID-33/FID-35 sont couverts
  par leurs tests d'intégration mis à jour.
- `pnpm install --frozen-lockfile` et `pnpm build` : réussis; build monorepo 12/12. Deux générations
  successives du client sont identiques. La grammaire PostgreSQL de 0019 est analysée.
- Parcours navigateur B10 : 1 test Playwright réussi. Probes API compilée : live 200, ready 200,
  accès non authentifié 401. Worker compilé démarré puis arrêté proprement par SIGTERM.
- CI de la PR : gate complet réussi dès la tentative 1 sur le code fonctionnel final.
- Limite : aucun parcours C09 sur appareil/simulateur réel n'a été exécuté; les tests C09 montent
  la logique réellement utilisée avec transport contrôlé, tandis que la preuve API -> PostgreSQL
  est portée séparément par les tests d'intégration réels.

## Risques et reprise

- La recette mobile C09 sur appareil reste à exécuter; elle ne remet pas en cause les invariants
  PostgreSQL déjà vérifiés mais reste nécessaire pour valider l'ergonomie et le compte à rebours.
- FID-37 devra verrouiller la redemption après compte/stock selon l'ordre documenté, vérifier
  `RESERVED` et l'échéance, puis poster le DEBIT canonique et confirmer la remise atomiquement.
  Il ne doit pas réutiliser la référence FID-36 comme nonce.
