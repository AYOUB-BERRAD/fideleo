# 03 — Architecture technique

## Choix acceptés
Monorepo TypeScript avec pnpm et Turborepo. Business web Next.js/React, application client React Native/Expo, API Node.js/NestJS avec adaptateur Fastify. PostgreSQL est la source de vérité. Redis et BullMQ gèrent cache, limites et traitement asynchrone. Monolithe modulaire, API-first et event-ready.
L’API et le worker sont deux processus du même produit et du même code de domaine, versionnés ensemble. Ce ne sont pas deux microservices. Pas de Kafka, Kubernetes, Temporal ou ClickHouse introduits. Chaque ajout futur exige un besoin mesuré et un ADR.

## Conteneurs logiques
| Composant | Responsabilité | État |
|---|---|---|
| apps/business | Console commerçant responsive, scan caméra, administration | Structure préparée |
| apps/customer | App iOS/Android Expo, QR, fidélités et récompenses | Structure préparée |
| apps/api | Entrée HTTP NestJS/Fastify, auth, autorisations, validation, cas d’usage | Structure préparée |
| apps/worker | Outbox, campagnes, scores, intégrations, projections | Dispatcher FID-31 et expirations FID-33 actifs |
| packages/domain | Invariants purs et événements par module | Contrats initiaux |
| packages/application | Ports et cas d’usage partagés API/worker | À implémenter par lot |
| packages/database | Schéma, migrations SQL, transactions et repositories | Modèle logique fourni |
| packages/contracts | OpenAPI et schémas des événements versionnés | Convention initiale |
| packages/config | Validation typée des variables de processus | Socle L0 |
| packages/api-client | Client généré depuis OpenAPI, sans logique serveur | Emplacement prévu |
| packages/design-tokens | Couleurs, espacements, typo ; web/native partagent des tokens | Socle FID-18 livré |
| packages/ui-web / ui-native | Composants adaptés aux plateformes | Primitives FID-18 livrées |

## Frontières de modules
Identity possède Customer et authentifiants ; Tenancy possède Tenant/Store/Staff ; Memberships possède l’adhésion et les consentements ; Loyalty possède programmes, activités, comptes et ledger ; Rewards possède catalogue et redemption ; Engagement possède tiers/challenges/streaks ; Campaigns possède segments et automations ; Integrations possède POS et webhooks ; Insights possède projections/score ; Copilot possède sessions, brouillons et validation ; Audit possède les traces d’actions.
Un module appelle le port public d’un autre ; il n’importe pas son repository. Domain ne dépend ni de NestJS, ni de BullMQ, ni de PostgreSQL. Les DTO web ne deviennent pas les entités métier. Le worker exécute les mêmes cas d’usage que l’API.

## Écriture transactionnelle
Une commande authentifiée résout le tenant et les permissions, valide l’idempotence, verrouille l’agrégat, vérifie les règles puis écrit métier + ledger éventuel + outbox dans une transaction PostgreSQL. Réponse seulement après commit. Aucune écriture Redis ne détermine si un crédit existe.
Le dispatcher lit les événements non livrés avec lease et reprise après crash, envoie un job avec event_id, puis marque la livraison. Un crash entre enqueue et marquage peut produire un doublon : chaque consommateur déduplique par (consumer_name,event_id) dans la même transaction que son effet. Les effets externes utilisent une delivery durable et une clé fournisseur ; un timeout ambigu doit être rapproché avant retry aveugle.
BullMQ implique des jobs conçus pour rester corrects après retry : [documentation officielle](https://docs.bullmq.io/patterns/idempotent-jobs). La garantie métier vient des contraintes PostgreSQL ; aucune promesse « exactly once » réseau.

FID-31 matérialise ce flux avec `idempotency_record`, `outbox_event`, `outbox_delivery` et
`consumer_receipt`. Une delivery `ENQUEUED` reste re-réclamable après son délai de visibilité tant
qu'un receipt n'a pas finalisé son consumer : une perte Redis ou un crash après enqueue peut donc
produire un doublon mais pas perdre la vérité durable. Le rôle `fideleo_worker`, distinct de
`fideleo_app`, est `NOSUPERUSER NOBYPASSRLS` et ne possède aucun accès brut aux quatre tables ; ses
fonctions `SECURITY DEFINER` bornées ne retournent au claim que les identifiants opaques et la lease.
Le job BullMQ contient seulement `eventId` et `consumerName`, puis le consumer relit et valide
l'enveloppe FID-17 depuis PostgreSQL. Le receipt et le callback métier partagent la même transaction.

FID-33 ajoute au même processus un poller d'expiration PostgreSQL-first. Il claim les comptes par
batch avec `FOR UPDATE SKIP LOCKED`; la clé de tranche et la transaction ledger/allocation/outbox
rendent un retry sans second débit. Redis n'est ni consulté pour décider qu'un lot expire, ni utilisé
pour conserver une hold.

## Cohérence et disponibilité
Lecture des points après une action sur le primaire PostgreSQL, cohérence forte. Segments, scores et agrégats : cohérence éventuelle avec watermark/as_of visible. Redis n’est jamais le seul stockage de réservations ou d’idempotence métier. Une perte Redis est reconstruisible depuis les tables durables et l’outbox.
Lorsque Redis est indisponible : opérations métier autorisées uniquement si les contrôles de sécurité requis restent exécutables ; notifications en attente dans l’outbox. Lorsque PostgreSQL est indisponible : aucun crédit ou redemption validé ; message de réessai, pas de succès simulé.

## Déploiement proposé et objectifs à mesurer
Services ou VM/conteneurs managés simples, PostgreSQL managé avec restauration temporelle, Redis privé, stockage objet pour exports et images. Environnements local, test, staging, production isolés ; aucun fournisseur cloud choisi silencieusement.
Objectifs initiaux de qualification, non promesses contractuelles : disponibilité API 99,9% mensuelle ; p95 lecture/écriture courante <500 ms hors fournisseur externe ; RPO 15 min et RTO 4h ; campagne prise en charge en <5 min hors plage silencieuse. Profil de charge à approuver : 100 tenants, 1 000 magasins, 100 000 memberships, 50 req/s soutenues et pic 200 req/s. Les tests doivent mesurer contention et tenants dominants.
Logs structurés avec request_id, tenant_id opaque, operation_id ; métriques de retard outbox, retries, stocks, collisions et échecs d’autorisation ; traces corrélées sans coordonnées personnelles.
L’adaptateur Fastify est supporté par NestJS ; les plugins et middlewares doivent être compatibles Fastify : [documentation officielle](https://docs.nestjs.com/techniques/performance).


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3407885
