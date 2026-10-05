# FID-46 — Customer 360 tenant-scoped

## Correctif local de fraîcheur après PR41 — 5 octobre 2026

- Base : `main 527f5af446e0a0cab6fe8b4f1f7380f2461ab364`, PR41 mergée et Jira Done.
  Branche distincte `fix/FID-46-tier-history-freshness` ; aucune publication ni réouverture Jira.
- Le [commentaire post-merge](https://github.com/mahirattar/fideleo/pull/41#discussion_r4183878586)
  est reproduit : le niveau calculé peut baisser après 365 jours tandis que l'attribution matérialisée
  reste ouverte. La réponse indiquait à tort `CURRENT` et un watermark égal à l'instant de lecture.
  Quatre régressions échouent sur le code initial avec ce faux `CURRENT` : sortie de fenêtre,
  état absent, backfill en attente et nouvelle version sans tiers.
- Migration additive `0039_fid_46_tier_history_freshness.sql` : lecture étroite et sans écriture.
  Elle confirme `CURRENT` seulement si l'état de réévaluation correspond au programme/version lu,
  n'a aucune échéance atteinte ni horodatage futur et concorde avec l'attribution active (hors limite
  de pagination de l'historique). Contexte Customer, tenant absent/différent et Membership étrangère
  refusés ; aucun SELECT brut accordé sur les états privés, EXECUTE réservé au rôle applicatif.
- Sinon Engagement devient `STALE`, `sourceAsOf: null` : `updated_at` est aussi écrit par le backfill
  et ne prouve pas une projection traitée. Le Profil, les consentements et les soldes gardent leur
  propre fraîcheur. Aucun recalcul matérialisant, reward ou événement tier n'est créé sur GET.
- L'UI explicite l'horodatage source non confirmé et remplace « en cours » par « état actuel à
  confirmer » sur les attributions ouvertes d'une projection en retard. Une relecture après
  réévaluation retrouve les dates de clôture et l'état courant.
- Les migrations 0001–0038 sont inchangées, notamment `0038_fid_46_opaque_timeline_ids.sql` ajoutée
  dans la session utilisateur. L'upgrade depuis 0038 vérifie la conservation des XID et de la
  définition SQL de la timeline opaque. Le correctif deadlock FID-42 reste une branche séparée,
  avec 0040 réservée pour éviter toute collision de numéro.
- Validation : 24 tests ciblés (8 nouveaux de fraîcheur, 12 API, 4 migrations fresh/upgrade/rerun)
  passent ; `pnpm install --frozen-lockfile`, `pnpm check` (912 tests, 144 fichiers) et `pnpm build`
  (12 tâches) réussissent ; 50 scénarios navigateur Business réussissent, dont 8 Customer 360.
  PostgreSQL 18/Redis locaux réels, Node 24.19.0 et pnpm 10.34.5. La migration 0038 est inchangée.
- Pré-revue indépendante Codex/ChatGPT : aucun nouveau finding bloquant ; verdict final ancré au
  SHA et preuves conservés dans `/workspace/fideleo-postmerge-fixes-2026-10-05/fid46-freshness/`.
  Pas de nouveau contrat HTTP ou client généré : les états STALE/sourceAsOf nullable existaient
  déjà. WorkOS réel non configuré. La correction worker FID-42 reste nécessaire séparément.

## État de reprise et implémentation locale — 5 octobre 2026

- Référence distante vérifiée : `e10ab3c57fdfb9e545e35d16458a865ff1ecb380`, contenant
  uniquement ce handoff, sur la base `957ae6654ec9295147a2f259436d33e29c47121a`.
  Le checkout cloud initial était propre sur `work` à cette base. Aucun code FID-46 local antérieur,
  ni fichiers `5432` / `6379`, ni skills `.agents/skills` n'étaient présents. Un travail non poussé
  d'une autre machine n'a donc pas été récupéré.
- Implémentation validée localement : contrats/OpenAPI/client, adaptateur PostgreSQL, contrôleur API,
  B06/B07 sous `/customers`, tests API/contrats/migrations/navigateur. Chaîne commit/PR/revue ChatGPT/CI/merge
  et clôture Jira autorisée ; les références GitHub et Jira font foi pour l'état de publication. Aucun déploiement.
- Le ticket Jira et sa référence Confluence ont été relus en lecture seule. FID-47 et FID-76 restent
  hors périmètre. Gemini écarté au profit de la revue indépendante ChatGPT.

### Choix effectifs

- `GET /tenants/{tenantId}/memberships` ajoute la liste en préservant le POST Customer existant.
  Recherche exacte par UUID Membership ou email vérifié actif, limite 1–50, filtre statut,
  curseurs bornés liés au tenant et aux filtres. Aucun lookup Customer global, aucune copie PII
  dans une table `member_profile`, aucun total inter-tenant.
- `GET .../{membershipId}/customer-360`, `/timeline`, `/notes`, `POST /notes` et
  `PATCH /notes/{noteId}` constituent la nouvelle surface. `customers.read` et `memberships.read`
  sont revalidées côté serveur ; réponses et proxy web portent `Cache-Control: no-store`.
- OWNER et MANAGER avec `allStores` ont la vue CRM. CASHIER et MANAGER limité aux magasins
  reçoivent seulement le profil minimal (pas d'email, notes, timeline, consentements ou soldes).
  Aucune portée magasin implicite : Membership n'a pas d'attribution magasin, et le contrôle
  existant de `customers.read` exige une portée explicite pour ces Managers. MARKETING et ANALYST
  sont refusés. Une éventuelle vue CRM filtrée par magasin nécessitera son propre contrat.
- Les lectures détaillées utilisent un snapshot PostgreSQL `REPEATABLE READ`, avec retry borné
  sur conflit de sérialisation. Le solde utilise `fideleo_loyalty_position`, la routine canonique
  existante qui règle aussi les expirations dues sous verrou. Customer 360 n'est jamais une source
  d'autorisation pour les commandes. Les moteurs tier/challenges/streaks existants sont réutilisés,
  sans calcul UI. Les 20 dernières attributions de tiers sont réutilisées depuis le lecteur canonique,
  avec dates, unités qualifiantes et indicateur explicite de troncature (lecture bornée à 21).
- Profil, fidélité, consentement et engagement exposent `asOf`, `sourceAsOf` et un état de fraîcheur.
  Les lectures synchrones sont CURRENT au snapshot ; absence de programme = UNAVAILABLE. Aucun SLA
  inventé ni nouveau cache asynchrone. L'UI montre aussi STALE et son watermark lorsqu'un tel état
  est fourni. Liste et notes retournent l'instant de leur lecture courante, tout en conservant dans
  le curseur la borne de création de la première page.
- Timeline fermée : adhésion, CREDIT/DEBIT, décisions de consentement, attributions de rewards.
  Ce n'est pas un historique exhaustif de tous les lifecycle/engagement events. Aucun payload source,
  clé d'idempotence, référence POS ou UUID Customer global. Ordre `(occurred_at, id COLLATE C)`
  décroissant ; curseur préserve les microsecondes, `asOf` et le snapshot de visibilité PostgreSQL.
  Un fait antidaté commité après la première page n'entre pas dans les suivantes, y compris dans
  un SAVEPOINT ou bloc PL/pgSQL EXCEPTION. `0037_fid_46_timeline_transaction_visibility.sql`
  remplace l'usage de `xmin` par un XID principal `xid8` persisté et imposé par trigger sur les trois
  sources append-only. La baseline historique vaut 0, sans réécriture des faits. La migration
  additive `0038_fid_46_opaque_timeline_ids.sql` remplace les UUID techniques des faits par des
  identifiants opaques déterministes, y compris dans le tie-breaker du curseur. Les migrations
  0036 à 0038 doivent être appliquées avant de servir FID-46 ; aucun curseur antérieur à 0037
  n'a été émis en production et cette baseline ne reconstitue pas un tel ancien snapshot.
- Migration additive immuable `0036_fid_46_customer_360.sql` : `customer_note` et
  `customer_note_audit`, FORCE RLS, FK composites, aucun CRUD runtime direct sur les notes,
  audit privé append-only. Mutation SQL étroite, search_path fixé, PUBLIC révoqué, revalidation
  Staff/tenant/Customer sous verrous partagés. Révision obligatoire en édition ; conflit = 409.
  Texte trim 1–2000 caractères sans contrôles/formatage, rendu comme texte. Pas de hard-delete.
- Après fermeture/effacement global : email nul et ancien email non recherchable ; notes historiques
  masquées et mutations refusées. Membership et timeline sans PII restent lisibles. L'audit privé
  conserve les révisions nécessaires et n'a pas d'API de lecture Business.
- B06/B07 couvrent chargement, vide, erreur, accès interdit, navigation clavier/focus, pagination,
  formulaires labellisés, erreurs reliées et conservation du texte après échec. Pas d'action débit,
  adjustment ou remise dans Customer 360. Au retour fiche→liste, les résultats précédents sont
  purgés avant relecture, y compris en cas de 403, pour ne pas réafficher une identité fermée.

### Validation locale et limites

- Node `24.19.0`, pnpm `10.34.5` via Corepack en cache `/tmp` ; installation frozen-lockfile réussie.
  PostgreSQL 18 et Redis locaux démarrés. WorkOS client/API key réels absents ; API testée avec
  authentificateur simulé et vraie autorisation Staff/PostgreSQL, pas de login fournisseur revendiqué.
- Tests ciblés : 12 scénarios API PostgreSQL (rôles/scopes, tenants exclusifs et partagés, recherche,
  curseurs, notes/audit/concurrence, RLS/pool reuse, snapshot sous commit concurrent, holds,
  refus d'une commande basée sur un ancien solde, fermeture et effacement via le port FID-27),
  3 tests contrats et 3 tests migrations fraîches/upgrade depuis 0035 et 0036/rerun. La migration
  vérifie aussi la préservation du consentement préexistant et le marqueur XID forcé dans une
  sous-transaction, même si le caller fournit 0.
- Navigateur : 49 tests Business réussis après corrections de revue, dont 7 B06/B07. Chromium système `151.0.7922.173` utilisé via
  `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium` ; le téléchargement Playwright était
  refusé par le proxy réseau (403). Les tests composant utilisent des fixtures HTTP, pas WorkOS réel.
- `pnpm check` final : 903/903 tests, 143 fichiers, sur base dédiée fraîche. Une première exécution sur
  la base partagée avait échoué sur quatre assertions de workers globaux à cause de fixtures
  persistantes d'anciennes exécutions ; la base existante a été préservée. Utiliser une base neuve
  pour reproduire toute la suite, dont les horloges injectées et claims globaux se polluent au rerun.
- Compatibilité OpenAPI avec `origin/main` et génération reproductible du client vérifiées.
- Revue indépendante effectuée par l'agent Codex `/root/fid46_review`, distinct de l'implémenteur :
  isolation/RLS, rôles/PII, notes/audit/concurrence, pagination, effacement et sources de solde.
  Deux P2 corrigés et relus (snapshot sous-transactions, ancien email réaffiché au retour liste),
  un P3 corrigé (UUID majuscules), et historique tiers B07 complété. Le reviewer a reproduit
  le défaut SQL puis sa correction et la préservation de l'historique dans une base isolée.
  Aucun autre P1/P2 concret laissé ouvert dans le périmètre examiné.
- Gemini/Antigravity et skill `fideleo-review` indisponibles : aucune utilisation revendiquée.
  Aucun binaire `gemini` / `agy` / `antigravity`, configuration utilisateur `.gemini` et variables
  Gemini/Google Cloud usuelles absents ; aucune installation ni connexion lancée.
- Vérification finale de reprise sur base fraîche `fid46_review_verified` : `pnpm check`
  (903/903 tests, 143 fichiers), navigateur Business (49/49), `pnpm build` (12/12 tâches),
  migrations 0001→0038, rerun et status sans pending. Compatibilité OpenAPI avec la base
  `957ae6654ec9295147a2f259436d33e29c47121a` vérifiée. Le test timeline confirme que
  les identifiants publics et curseurs ne contiennent plus les UUID des faits sources.
- Un passage a révélé un deadlock `40P01` entre deux workers de tiers dans le test FID-42.
  Le reviewer l'a reproduit indépendamment sur 0001→0035 sans FID-46 : ordre de verrous inversé
  entre backfill et traitement des échéances (`0032`). Défaut préexistant conservé visible,
  à corriger séparément ; aucun retry ni test masqué ajouté ici. Preuve locale :
  `/tmp/fid42-baseline-deadlock.log` et `/tmp/fid42-baseline-deadlock.cjs`.
- CI distante et revue du SHA final sont des gates avant merge ; vérification post-merge avant Jira Done.
  La recette du login WorkOS réel reste une limite explicite, sans déploiement revendiqué.
- Revue indépendante de reprise : le SHA initial `f514187` exposait des UUID de faits internes
  dans la timeline et ses curseurs, contrairement au critère Jira de non-exposition des clés
  techniques. Correction additive 0038 et assertions de non-exposition validées. CI du SHA
  corrigé à vérifier sur la PR avant merge.

### Reproduction et rollback

- Exécuter les migrations avec `DATABASE_MIGRATION_URL` (rôle owner distinct), puis fournir
  `DATABASE_URL` / `DATABASE_WORKER_URL` de la même base de test fraîche à `pnpm check`.
- `pnpm build` après `pnpm check` ; navigateur avec la variable d'exécutable ci-dessus si le
  Chromium Playwright n'est pas installé. Les autres comportements CI du navigateur sont inchangés.
- Rollback applicatif : retirer la surface Customer 360/revenir au code précédent tout en conservant
  les tables d'audit et la migration appliquée. Aucune migration destructive ou suppression de notes
  n'est fournie ; corriger la base par migration additive si nécessaire.

## Périmètre

- Base : `957ae6654ec9295147a2f259436d33e29c47121a` (`main` après merge FID-45).
- Branche : `feature/FID-46-customer-360-tenant-projection`.
- Jira : FID-46, In Progress, parent FID-8.
- Référence backlog : US-033 — Construire Customer 360 avec projection tenant.
- Dépendances : FID-22 / US-009, FID-25 / US-012, FID-31 / US-018, FID-39 / US-026 — toutes Done.
- FID-42/43/44/45 sont déjà sur `main` et leurs projections engagement doivent être réutilisées.
- Hors périmètre : FID-47 segmentation, churn, campagnes, automations, Copilot, nouveau partage inter-tenant.

## Sources de vérité

Lire avant implémentation :

- `AGENTS.md`
- `CODEX_HANDOFF.md`
- `docs/12-handoff.md`
- `docs/04-domain.md` — frontière identité / CRM
- `docs/06-security.md`
- `docs/07-api.md`
- `docs/09-screens.md` — B06 / B07
- `docs/data-model.json` — `member_profile`, `customer_note` (design logique uniquement)
- implémentations réelles Membership, Consent, Customer Loyalty, Tier, Challenge, Streak et Staff access.

L'ordre de vérité est :
1. Jira FID-46 pour le besoin ;
2. décisions déjà acceptées dans les ADR et docs sécurité ;
3. code/migrations/tests déjà mergés pour les invariants effectifs ;
4. le snapshot data-model n'est jamais recopié mécaniquement.

ADR-009 n'est pas un gate de FID-46 : ce ticket ne livre ni campagnes ni avis. Ne pas l'accepter ou le modifier dans ce ticket.

## Besoin Jira

### B06 — Clients

Livrer une liste Business paginée et bornée des Memberships du tenant courant.

Obligations :
- aucune recherche Customer globale ;
- la relation Membership du tenant doit être la porte d'entrée de toute recherche ;
- recherche bornée et rate/size-safe selon les conventions existantes ;
- filtres minimaux : statut Membership ; les segments avancés restent FID-47 ;
- pagination keyset stable ;
- aucun `customer_id` global exposé dans la surface Business ;
- résultat minimal pour Cashier ;
- les champs nominaux supplémentaires ne sont exposés qu'aux rôles réellement autorisés.

Si la recherche utilise un email vérifié :
- joindre/scoper d'abord par Membership tenant-owned ;
- ne jamais chercher globalement un Customer puis vérifier son tenant après coup ;
- ne pas introduire un index ou une copie PII non nécessaire ;
- conserver les règles FID-27 d'effacement : email désidentifié => `null` côté Business.

### B07 — Customer 360

La fiche est identifiée par `membershipId`, pas par Customer global.

Elle doit agréger en lecture :
- lifecycle Membership ;
- profil minimal / email autorisé selon rôle ;
- consentement courant du tenant ;
- position fidélité : balance, available, debt, holds utiles ;
- tier courant et historique utile ;
- challenges ;
- streaks ;
- timeline métier paginée ;
- notes CRM tenant-scoped ;
- metadata de fraîcheur / `asOf`.

Ne recalculer aucun moteur FID-42/43/44 dans le front.
Réutiliser les gateways / fonctions DB / projections autoritatives existantes ou des ports de lecture étroits.

## Autorisation par rôle

Le modèle actuel donne :
- OWNER : `customers.read`, `memberships.read`
- MANAGER : `customers.read`, `memberships.read`
- CASHIER : `customers.read`, `memberships.read`
- MARKETING : `customers.read`
- ANALYST : pas de `customers.read`

Ne pas confondre possession de `customers.read` avec droit à tous les champs.

### Cashier

Le Cashier doit rester sur un profil minimal :
- membershipId ;
- statut Membership ;
- informations strictement nécessaires à l'opération ;
- aucun email nominatif ;
- aucune note CRM ;
- aucun historique CRM étendu ;
- aucune information sur les autres enseignes du Customer.

Préserver le comportement existant de `BusinessMembershipsController` qui masque déjà
`verifiedEmail` aux rôles autres que OWNER/MANAGER.

### Owner / Manager

Peuvent obtenir la vue Customer 360 nominative tenant-scoped nécessaire au CRM :
- email vérifié si encore disponible ;
- notes CRM ;
- timeline / fidélité / engagement ;
- consentement du tenant.

### Marketing

Ne pas lui donner implicitement les notes CRM ou les données opérationnelles détaillées parce qu'il
possède `customers.read`. Exposer uniquement ce qui est nécessaire et déjà autorisé au besoin CRM/
segmentation ; FID-47 élargira la segmentation selon son propre contrat.

### Analyst

Aucune surface nominative B06/B07.

### Notes CRM

Interprétation minimale sûre pour FID-46 :
- lecture + création/modification par OWNER/MANAGER uniquement ;
- Cashier/Marketing/Analyst ne reçoivent pas le contenu des notes ;
- chaque note porte tenant, Membership, auteur Staff et timestamps ;
- toute création/modification produit un audit ;
- pas de hard-delete dans FID-46 sauf exigence déjà existante ;
- si édition : utiliser contrôle optimiste / version ou timestamp préconditionné et conserver l'audit
  de l'ancienne valeur sans exposer un historique PII inutile au front.

Ne pas ajouter une nouvelle permission globale uniquement pour ce ticket sauf nécessité démontrée ;
un contrôle de rôle étroit peut être préférable pour ne pas élargir la matrice existante.

## Isolation et RLS

Toute nouvelle table tenant-owned :
- `tenant_id NOT NULL` ;
- FK composites tenantées ;
- `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` ;
- policy utilisant uniquement le contexte transactionnel `app.tenant_id` ;
- rôle applicatif non propriétaire / non BYPASSRLS ;
- pas de droit table plus large que nécessaire ;
- fonctions `SECURITY DEFINER` seulement si besoin, avec `search_path = pg_catalog`, privées de PUBLIC.

Tests obligatoires :
- tenant A / tenant B ;
- UUID Membership connue d'un autre tenant ;
- pool connection reuse sans fuite de tenant context ;
- absence de contexte tenant => aucune donnée ;
- Customer global partagé entre A/B => B ne voit que sa Membership B.

## Modèle de données

Le logical model propose `member_profile` et `customer_note`.
Confronter cela au code réel.

### Member profile

Ne créer `member_profile` que si FID-46 a réellement besoin de données tenant-owned absentes des
tables actuelles. Ne dupliquer ni email global ni statut Membership.

Si aucun champ tenant-owned éditable n'est nécessaire, ne pas créer une table juste pour correspondre au
snapshot documentaire.

### Customer note

Une migration additive après 0035 est probablement nécessaire si aucune table équivalente n'existe.
Conserver :
- id UUID ;
- tenant_id ;
- membership_id ;
- author staff membership ;
- body borné ;
- created_at / updated_at ;
- révision/précondition si édition ;
- contraintes tenantées et RLS.

Valider body avant cast/écriture :
- trim explicite selon conventions projet ;
- longueur maximale raisonnable documentée ;
- refuser vide / contrôle non autorisé ;
- ne jamais interpréter/render du HTML non sûr.

## Timeline Customer 360

La timeline doit être une lecture explicable, pas un nouvel event store.

Sources candidates déjà existantes, selon pertinence :
- lifecycle Membership ;
- Activity acceptée ;
- RETURN / CORRECTION ;
- mouvements loyalty lisibles ;
- RewardGrant / revocation ;
- Redemption ;
- tier transitions ;
- challenge completion/disqualification ;
- streak success/break/late review ;
- consent decisions si utile à B07.

Ne pas exposer :
- `source_key` ;
- idempotency keys ;
- références secrètes POS ;
- Customer global UUID ;
- payloads outbox internes ;
- actor PII inutile.

Chaque item de timeline doit avoir un type public fermé, un timestamp métier clair et une provenance
explicable sans révéler l'infrastructure.

### Pagination temporelle

- Fixer un `asOf` serveur au premier appel.
- Le cursor doit conserver ce même `asOf` sur les pages suivantes.
- Ordre déterministe avec tie-breaker stable.
- Les nouveaux événements postérieurs au snapshot ne doivent pas faire glisser/dupliquer les pages.
- Limite maximale stricte.

Ne pas construire une pagination OFFSET non bornée sur un historique potentiellement long.

## AsOf, watermark et fraîcheur

US-033 exige des projections datées.

Ne pas inventer un SLA arbitraire de fraîcheur.

Pour une projection calculée synchroniquement dans la transaction de lecture :
- retourner un `asOf` serveur ;
- elle peut être marquée courante pour cet instant si elle est reconstruite depuis les faits visibles.

Pour une projection réellement matérialisée/asynchrone :
- retourner son watermark/sourceAsOf réel ;
- signaler explicitement qu'elle est en retard si elle ne couvre pas l'instant demandé ;
- ne jamais masquer ce retard derrière un booléen sans timestamp explicable.

Le front doit afficher la fraîcheur lorsqu'elle n'est pas courante.

## Interdiction d'utiliser Customer 360 comme vérité d'écriture

Customer 360 est une surface de lecture/CRM.

Aucune commande de :
- loyalty debit ;
- redemption ;
- fulfillment ;
- loyalty adjustment ;
- reward grant ;
- tier/challenge/streak effect

ne doit accepter balance, tier, eligibility ou état provenant du payload Customer 360.

Les actions UI éventuelles doivent naviguer/appeler les commandes existantes qui revalident
autorisation et état autoritatif côté serveur.

Une projection stale ne doit donc jamais pouvoir autoriser un débit ou une remise.

## API proposée

Rester minimal et cohérent avec les conventions existantes.

Exemples possibles à adapter au code réel :
- `GET /v1/business/customers` ou `/business/memberships` pour B06 ;
- `GET /v1/business/memberships/{membershipId}/customer-360` pour B07 ;
- `GET /v1/business/memberships/{membershipId}/timeline` si pagination séparée préférable ;
- `GET|POST|PATCH /v1/business/memberships/{membershipId}/notes` pour notes autorisées.

Choisir la convention qui minimise la duplication avec les routes Membership existantes.
Ne pas créer simultanément plusieurs routes équivalentes.

Les réponses doivent être role-shaped côté serveur, pas simplement masquées dans React.

## Business UI

Ajouter B06/B07 dans le shell Business :
- navigation `Clients` ou `CRM` cohérente avec docs/09 ;
- B06 : recherche, filtres minimaux, pagination, états empty/error/forbidden ;
- B07 : sections Profil, Fidélité, Engagement, Timeline, Consentement, Notes ;
- chaque section affiche `asOf`/freshness pertinent ;
- notes accessibles seulement aux rôles autorisés ;
- aucune donnée d'exemple présentée comme réelle.

Accessibilité :
- navigation clavier ;
- focus visible ;
- formulaire note labelisé ;
- erreurs reliées au champ ;
- double submit bloqué sans remplacer idempotence/contrôle serveur ;
- état de sauvegarde explicite ;
- ne pas dépendre uniquement de la couleur pour stale/error/status.

## Customer CLOSED / erased

Tester :
- Membership conservée historiquement ;
- Customer CLOSED ne devient pas actif via Customer 360 ;
- Customer erased : `verifiedEmail = null` ;
- aucun ancien email ne doit subsister dans une nouvelle projection/cache/note système ;
- timeline continue de référencer la Membership opaque, pas une PII historique reconstruite.

## Concurrence

Notes :
- deux edits concurrents ne s'écrasent pas silencieusement ;
- précondition optimiste requise si édition autorisée.

Timeline :
- snapshot `asOf` stable sous nouveaux événements concurrents.

Lifecycle :
- suspension/closure pendant lecture Customer 360 peut rendre la réponse immédiatement ancienne ;
  l'API doit fournir timestamps/asOf, et toute commande ultérieure doit revalider côté serveur.

## Tests de risques minimum

### Isolation / sécurité
- A possède Customer/Membership A ; B ne peut ni chercher ni lire A ;
- même Customer global membre de A et B : chaque tenant ne voit que sa Membership ;
- Cashier reçoit profil minimal et jamais notes/email ;
- Marketing ne reçoit pas notes/opérations détaillées ;
- Analyst refusé ;
- Owner/Manager autorisés conformément au contrat ;
- RLS tenant A/B avec rôle runtime ;
- contexte tenant absent ;
- pool reuse.

### Recherche / liste
- pagination keyset sans doublon ;
- limite max ;
- filtres statut ;
- recherche ne traverse jamais Customer global hors tenant ;
- Customer erased non retrouvable via ancien email.

### B07 / projections
- balance/available/debt cohérents avec FID-39 ;
- tier/challenge/streak provenant des projections existantes ;
- `asOf` cohérent ;
- projection retardée signalée ;
- timeline bornée et déterministe ;
- événements au même timestamp paginés sans doublon/perte ;
- nouvelle Activity pendant pagination ne modifie pas le snapshot.

### Notes
- création Owner/Manager ;
- Cashier/Marketing/Analyst refusés ;
- cross-tenant refusé ;
- body vide/trop long refusé ;
- audit atomique avec mutation ;
- édition concurrente => conflit, pas lost update ;
- aucune suppression silencieuse.

### Privacy
- CLOSED ;
- erased ;
- email nul après erasure ;
- aucun Customer global id dans API Business ;
- aucun source_key/idempotency key/POS secret.

### Non-régression
- routes Membership existantes ;
- Operations ;
- Customer Loyalty ;
- Engagement FID-45 ;
- staff authorization ;
- OpenAPI/client.

## Validation attendue

- `pnpm install --frozen-lockfile` si nécessaire ;
- migration depuis 0035 + installation fraîche 0001→latest si migration ajoutée ;
- second migrate + `migrate:status` propres ;
- tests ciblés domain/application/database/API/Business browser ;
- tests RLS/role-shaping ;
- `pnpm generate:api-client` ;
- `pnpm check:api-client` ;
- compatibilité OpenAPI avec `main` ;
- `pnpm check` ;
- `pnpm build` ;
- CI GitHub verte.

## Contraintes de livraison

- Zero auto-deploy.
- Ne pas merger automatiquement.
- Ne pas démarrer FID-47 ou les tickets suivants.
- Ne pas modifier FID-76.
- Préserver les fichiers locaux préexistants non suivis `5432` / `6379`.
- PR liée à FID-46.
- Après PR : review Codex GitHub + review indépendante Gemini avec `fideleo-review`.
- Corriger les findings P1/P2 pertinents, résoudre les threads, puis re-review du SHA final.
- Merge seulement après validation finale.
- Après merge : commentaire de livraison Jira puis FID-46 → Done.
