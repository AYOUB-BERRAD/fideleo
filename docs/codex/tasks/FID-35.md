# FID-35 — Grants de fidélité / droits individuels à récompense

## Périmètre

US-022 livre `RewardGrant`, une attribution interne idempotente, la lecture Customer paginée et
l'écran C10. Les réservations/libérations FID-36, les remises/nonce/consommations FID-37, les
producteurs tiers/challenges automatiques et toute mutation ledger/FIFO/hold/stock sont exclus.

Sources relues : Jira FID-35 et ses commentaires, EP-05/US-022, Domain Model, ERD Rewards et
ADR-007 Confluence accepté. Le stock reste attaché à Reward/Store conformément à FID-34 fusionné,
malgré l'ancien snapshot ERD qui le rattachait à RewardVersion. Le registre Git peut encore afficher
ADR-006 « Proposé » alors que Confluence consigne son acceptation; FID-35 ne modifie aucun statut
d'ADR.

## Invariants et choix techniques

- Migration unique `0018_fid_35_reward_grants.sql`; aucune migration 0001→0017 n'est modifiée.
- Le grant est tenant-owned, immutable et unique par
  `(tenant_id,membership_id,source_type,source_ref)`. Cette identité ne contient ni clé HTTP, ni
  delivery/request UUID, ni RewardVersion.
- Une première attribution exige Membership ACTIVE, Reward ACTIVE et la RewardVersion publiée
  explicitement demandée. Même source/même version/dates rejoue le résultat; une différence est un
  conflit. Le replay conserve version et dates, y compris après retrait, nouvelle publication ou
  échéance.
- L'état V1 persistant est `ACTIVE`. La validité dérivée est `NOT_YET_VALID` avant `granted_at`,
  `VALID` sur `[granted_at,expires_at)` et `EXPIRED` exactement à l'échéance; `NULL` est sans
  échéance. Les gardes domaine et SQL ne réservent rien.
- L'adaptateur interne combine l'idempotence FID-31 et un verrou advisory transactionnel sur la
  source durable. Grant, audit et outbox `reward.granted` v1 sont atomiques. Le payload ne contient
  ni PII ni `source_ref`; aucun consumer fictif n'est enregistré.
- Les FK Membership/RewardVersion sont composites tenant-safe. RLS est activée/forcée;
  `fideleo_app` n'a aucun CRUD table et n'exécute que des fonctions étroites `SECURITY DEFINER`,
  `search_path=pg_catalog`, sans `EXECUTE PUBLIC`.
- `GET /v1/me/memberships/{membershipId}/reward-grants` vérifie session Customer, propriété et
  Membership ACTIVE. La projection étroite restitue uniquement la version du grant, même RETIRED,
  sans élargir le catalogue Customer aux autres versions historiques ou DRAFTs.
- C10 affiche contenu historique, coût bigint sous forme de chaîne, unité, conditions, dates,
  validité et pagination. Une identité de contexte persistée en mémoire — génération de session,
  génération de Membership et identifiant de requête — interdit à toute réponse obsolète de
  modifier données, curseur, message ou loading. Aucun bouton de réservation ou état FID-36/FID-37
  n'est simulé.
- `CustomerSessionManager` applique aussi cette isolation à la persistance sécurisée : logout et
  chaque échange d'autorisation avancent synchroniquement une génération; `restore`, `accessToken`
  et `completeAuthorization` ne peuvent ensuite ni restituer, ni sauvegarder, ni effacer depuis une
  génération obsolète. Les opérations courtes `load/save/clear` sont sérialisées; les appels réseau
  restent hors de cette file afin qu'un refresh ou une révocation lente ne bloque pas la session
  suivante.
- C08 et C10 partagent une seule `FlatList` selon le mode demandé. Les cartes, l'état vide, la
  pagination et la déconnexion appartiennent au même contenu défilant; les pages de grants sont
  dédupliquées par `grantId`.

## État réel

Le domaine, le cas d'usage, l'adaptateur PostgreSQL, la migration, l'événement, le contrat OpenAPI,
le client généré, le contrôleur Customer et C10 sont implémentés sur
`feature/FID-35-reward-grants`. Aucun producteur automatique n'est raccordé : seuls les futurs
producteurs internes autorisés peuvent appeler le service d'attribution.

## Validation

- `pnpm install --frozen-lockfile` : vert avec Node 24.19.0 et pnpm 10.34.5.
- PostgreSQL 18 / Redis 7 locaux dédiés : migrations vierges 0001→0018 vertes; second `migrate`
  et `migrate:status` retournent chacun `applied=[]`, `pending=[]`.
- `pnpm check` : vert, 82 fichiers et 541 tests; secret scan, frontières d'architecture,
  OpenAPI, client généré, lint, typecheck et format inclus. Les quatre tests C10 livrés initialement
  étaient des tests de fonctions de présentation; cette suite en compte désormais 5 avec la
  déduplication de pagination. Elle est complétée par 7 tests du composant réellement monté et
  15 tests du gestionnaire de session.
- Les 7 tests montés pilotent des promesses différées et couvrent logout lent/échoué, Customer
  A→B, réponse après logout, Membership A→B→A, réponses Membership/C08 obsolètes, pagination d'une
  ancienne Membership, erreur/finally obsolètes et liste longue. La vérification mobile rend 14
  droits avec `initialNumToRender=6`, atteint première/dernière carte, pagination et déconnexion,
  ajoute la page suivante sans doublon.
- Les 10 nouveaux scénarios du gestionnaire reproduisent puis ferment les courses de refresh et de
  restore tardifs (succès/échec), d'autorisation concurrente, de refresh après logout, de révocation
  lente/échouée et de `save/clear` retardés. Un huitième test de composant monté utilise le vrai
  gestionnaire avec un stockage mémoire : A déclenche un refresh, logout puis B se connecte, la
  réponse A est ignorée, B reste persisté et le chargement suivant emploie le jeton B.
- `pnpm --filter @fideleo/business test:browser` : 1 parcours B10 passé; C10 est couvert par ses
  tests de composant React Native monté avec adaptateurs réseau différés. Il ne s'agit pas d'un
  parcours sur appareil/simulateur relié à l'API et PostgreSQL.
- `pnpm build` : vert, 12/12 tâches. Deux générations successives du client conservent l'empreinte
  `329cfba63e337db3ebe6eba7546b026d4175e2ab579a60bfa5b5fbdea85f3565`, sans diff Git.
- OpenAPI v1 compatible avec la base FID-34 `5e50cd3adc200f30d10fa26bcd023f671be64e88`.
- GitHub Actions PR #23, SHA `b050d5ef46271a274c6ed2ebd16cdf8d40738a80`, run `35490397792`
  tentative 1 : quality gate complet vert en 4 min 03 s; migrations, 541 tests, B10, build, probes
  API et arrêt SIGTERM du worker inclus.

## Risques et prochaine reprise

La disponibilité de stock ou d'unités ne fait pas partie de la validité d'un grant. FID-36 devra
réutiliser le garde dans sa transaction, puis gérer comptes, FIFO, stock et réservation durable de
10 minutes selon ADR-007. FID-37 restera responsable du nonce et de la remise. La recette intégrée
FID-34 demeure une réserve distincte; FID-35 ne change pas son statut Jira.
