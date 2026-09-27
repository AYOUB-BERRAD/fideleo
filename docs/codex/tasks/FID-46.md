# FID-46 — Customer 360 tenant-scoped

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
