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

- Migrations : `0019_fid_36_atomic_redemptions.sql` puis correctif de revue
  `0020_fid_36_review_fixes.sql`; 0001 à 0019 restent immuables.
- TTL : `expires_at = reserved_at + 10 minutes`, instants serveur normalisés à la milliseconde
  exposée par JSON; invalide dès `now >= expires_at`. Le point d'admissibilité d'une nouvelle
  réservation est pris après les verrous compte, lots FIFO, catalogue/grant, magasin et stock. Le
  grant, les lots, le stock et le TTL sont évalués à cet instant commun; un replay conserve
  toujours le TTL initial.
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
  relit l'état actuel sans prolonger le TTL. C09 persiste avant envoi l'intention incertaine dans
  le stockage sécurisé, sous une clé Customer/Membership, puis la réconcilie avec `intentKey`
  renvoyé par le serveur après reconnexion ou remontage. Une nouvelle opération volontaire efface
  explicitement cette intention et obtient de nouveaux UUID. Un index partiel empêche deux
  réservations actives du même grant.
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
- Avant une décision de stock, une primitive interne règle par lots bornés les engagements échus
  du Reward/Store, y compris ceux d'autres comptes et ceux de coût zéro. Elle verrouille chaque
  compte puis ses lots avant que les triggers atteignent le stock; aucun accès inter-Customer
  n'est exposé par l'API.
- C09 intégré dans la FlatList Customer, entrées depuis C08 et depuis un grant C10, intention stable
  après réponse perdue et remontage, lecture serveur, pagination et annulation. Le mode grant
  affiche et envoie la même RewardVersion historique (coût, unité, description et conditions) et
  possède une sortie explicite vers le catalogue courant.
- Contrats Zod, OpenAPI canonique et client généré.

## Validation

- Correctifs de revue : 19 tests ciblés UI/stockage/contrats réussis localement. Ils couvrent le
  remontage après réponse perdue, la persistance Customer/Membership, la RewardVersion historique
  d'un grant et la sortie explicite du mode grant.
- Quality gate GitHub `35521271370`, tentative 1 : 88 fichiers et 567 tests réussis sur PostgreSQL
  18 et Redis 7 sur le SHA `d6e20ba`. Les fichiers de tests sont sérialisés parce que les pollers
  PostgreSQL sont globaux et que les suites d'expiration injectent des horloges futures; les preuves
  de concurrence restent exécutées sur plusieurs connexions à l'intérieur de chaque suite. La suite
  Redemption PostgreSQL compte 13 tests; ses
  frontières temporelles sont dérivées du timestamp PostgreSQL persistant afin de vérifier sans
  ambiguïté l'instant précédant l'échéance et l'échéance exacte. Le nettoyage d'une course accepte
  uniquement une annulation réussie ou une expiration terminale complètement libérée. Le
  parcours contrôleur API → vrais cas d'usage → PostgreSQL ajoute 1 test de création, replay,
  liste, détail et annulation.
- Les preuves PostgreSQL couvrent l'attente de verrou avec grant expirant, l'annulation franchissant
  l'échéance, le règlement inter-comptes avec coûts positif et nul, deux demandes concurrentes,
  deux workers sur des lignes encore `RESERVED`, la course annulation/expiration et les rollbacks
  injectés après métier puis après outbox.
- Migration PostgreSQL 18 vierge 0001 → 0020 réussie. Deuxième migration et statut :
  `applied=[]`, `pending=[]`. Les tests d'upgrade depuis 0019 et les tests historiques FID-33/FID-35
  incluent 0020.
- Secrets, frontières d'architecture, compatibilité OpenAPI, contrats, client reproductible, lint,
  typecheck et format sont verts. `pnpm install --frozen-lockfile` réussit; `pnpm build` réussit en
  12/12 tâches. Le parcours navigateur B10 réussit (1 test), les probes API retournent live=200,
  ready=200 et non authentifié=401, puis le worker compilé s'arrête proprement sur SIGTERM.
- L'environnement local de reprise n'expose ni PostgreSQL/Redis ni l'accès Docker : le `pnpm check`
  local échoue sur les seules connexions d'infrastructure (`ECONNREFUSED`), alors que ses contrôles
  statiques et ses tests sans infrastructure sont verts. La preuve complète est le quality gate
  ci-dessus.
- Limite : aucun parcours C09 sur appareil/simulateur réel n'a été exécuté; les tests C09 montent
  la logique réellement utilisée avec transport contrôlé, tandis que la preuve API -> PostgreSQL
  est portée séparément par les tests d'intégration réels.

## Risques et reprise

- La recette mobile C09 sur appareil reste à exécuter; elle ne remet pas en cause les invariants
  PostgreSQL déjà vérifiés mais reste nécessaire pour valider l'ergonomie et le compte à rebours.
- FID-37 devra verrouiller la redemption après compte/stock selon l'ordre documenté, vérifier
  `RESERVED` et l'échéance, puis poster le DEBIT canonique et confirmer la remise atomiquement.
  Il ne doit pas réutiliser la référence FID-36 comme nonce.
