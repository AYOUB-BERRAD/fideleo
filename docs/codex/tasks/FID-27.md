# FID-27 — Gérer export, fermeture et effacement client

## Base et branche

- Base exacte : `main@078fdb61f70558ed11cbe62f4ea3404b5f2873b3` (post-FID-26).
- Branche : `feature/FID-27-customer-data-rights`.
- Jira : FID-27 / US-014.
- Dépendances FID-23, FID-24 et FID-25 : Done.
- Ne pas merger sans revue indépendante puis `GO merge FID-27` explicite.

## Objectif

Implémenter les droits Customer V1 d'export, de fermeture et d'effacement sans casser les invariants d'identité globale, de Membership, de consentement, d'audit ni les futurs historiques financiers/loyalty.

## Invariants

- Toutes les opérations sont Customer bearer uniquement et portent sur le Customer authentifié ; aucun `customerId` arbitraire dans les commandes publiques.
- Une vérification d'identité/session renforcée doit précéder les opérations destructives ou d'export sensible ; réutiliser les primitives WorkOS existantes sans créer une nouvelle identité.
- L'export d'un Customer ne contient aucune donnée d'un autre Customer, y compris via Membership, consentements, QR ou relations tenant-owned.
- Fermeture et effacement sont distincts : fermer bloque l'usage opérationnel ; effacer purge/désidentifie les PII selon une stratégie explicite tout en préservant les références nécessaires aux historiques non-PII.
- Ne jamais supprimer/rewrite les historiques append-only de consentement pour masquer une PII qui n'y est pas stockée. FID-25 reste source de vérité historique.
- Ne jamais casser les FK ou futures écritures ledger/audit. Les identifiants opaques internes peuvent être conservés lorsqu'ils ne sont plus rattachables à une identité personnelle.
- Aucun hard-delete générique du Customer tant que des références historiques doivent survivre.

## Modèle d'effacement

Préférence V1 : désidentification irréversible du Customer global plutôt qu'un `DELETE customer` en cascade.

À l'effacement :
- Customer passe CLOSED si nécessaire ;
- révoquer/invalider les sessions/tokens applicatifs Customer accessibles par le système ;
- révoquer les QR actifs ;
- supprimer ou remplacer les PII directes de `customer` (provider/subject/email) par des valeurs non réversibles compatibles avec les contraintes d'unicité ;
- aucune PII ne doit être copiée dans le journal d'effacement ;
- les Memberships peuvent rester avec un Customer désidentifié pour préserver les relations/historiques, mais ne doivent plus fournir un profil Customer exploitable ;
- les consentements historiques restent append-only et liés à la Membership, sans ajout de PII ;
- aucune réactivation implicite d'un Customer effacé.

Le modèle exact doit être démontré par SQL, contraintes et tests.

## Journal d'effacement rejouable

Critère Jira central : après restauration d'une sauvegarde antérieure, l'effacement doit pouvoir être réappliqué.

Concevoir un `customer_erasure_journal` ou mécanisme équivalent :
- identifiant interne stable permettant de retrouver la donnée restaurée sans PII en clair ;
- append-only ;
- date de demande/exécution ;
- état minimal nécessaire au replay ;
- aucune PII en clair ;
- écriture idempotente ;
- replay idempotent.

Le journal de référence servant au replay ne peut pas dépendre uniquement de la même sauvegarde qui restaure les anciennes PII. Si le monorepo ne dispose pas encore d'un stockage externe immuable, implémenter la primitive applicative/DB et documenter explicitement l'exigence d'exploitation : le journal doit être sauvegardé/répliqué séparément de la sauvegarde de données restaurable, puis rejoué après restore. Ne prétendre pas résoudre l'orchestration de backup si elle n'existe pas dans le projet.

Tester au niveau PostgreSQL une simulation réaliste de replay : réintroduire une ligne Customer contenant les anciennes PII dans un environnement de test, appliquer le journal/replay, puis démontrer que les PII sont de nouveau désidentifiées sans duplication ni corruption des historiques.

## Export

Surface V1 Customer-only recommandée : demande d'export puis téléchargement borné/expirable, sans exposer un objet illimité en mémoire.

L'export doit inclure uniquement les données V1 réellement détenues sur le Customer, par exemple selon le schéma final :
- profil Customer actuel ;
- Memberships du Customer ;
- consentements propres à ces Memberships ;
- métadonnées QR utiles si elles sont exportables sans secret/token/hash ;
- aucune donnée d'un autre Customer ;
- aucune information Staff interne non nécessaire ;
- aucun token secret, hash QR, provider secret ou credential.

Ne pas exporter les données d'autres Customers d'un même tenant.

## Artefact/lien d'export

Le critère Jira impose qu'un lien expiré soit inaccessible.

V1 possible :
- `customer_export` / request metadata globale Customer-owned ;
- export généré de manière déterministe ;
- token de téléchargement opaque CSPRNG, hash-only en base ;
- TTL court explicite ;
- one-shot ou réutilisation bornée selon le design retenu ;
- expiration vérifiée côté serveur ;
- révocation après fermeture/effacement ;
- aucun stockage public non signé.

Ne pas introduire S3/GCS si aucune infrastructure objet n'est déjà décidée. Un téléchargement authentifié/streamé ou un artefact temporaire DB de petite taille peut être acceptable pour V1 si borné et documenté. Ne pas stocker inutilement une copie longue durée de PII exportée.

## Fermeture

- Endpoint Customer-only explicite.
- Fermeture idempotente.
- `customer.status = CLOSED` et `closed_at` cohérents.
- Révoquer les QR actifs et empêcher nouvelles émissions/opérations Customer nécessitant ACTIVE.
- Définir l'impact sur Memberships sans les supprimer arbitrairement ; aucun auto-close tenant-wide destructif sans exigence Jira.
- Les historiques consent/audit restent cohérents.
- Les sessions Customer existantes doivent être invalidées ou devenir inutilisables selon les primitives WorkOS/FID-23 réellement disponibles.

## RLS et autorisation

- Customer global reste global ; ne pas ajouter `tenant_id` à `customer`.
- Toute table tenant-owned ajoutée reste ENABLE+FORCE RLS et respecte le pattern FID-24/FID-25/FID-26 : une perspective tenant ne doit jamais s'élargir lorsqu'un principal Customer est actif.
- Les opérations export/close/erase ne prennent jamais `tenantId` comme preuve d'autorisation.
- Les repositories doivent partir du `customerId` résolu par l'authentification, jamais d'un id fourni par le body.

## Concurrence et idempotence

Tester explicitement :
- 2 fermetures concurrentes ;
- 2 effacements concurrents ;
- fermeture + effacement concurrents ;
- demande export concurrente avec fermeture/effacement ;
- replay du journal 2 fois ;
- export refusé/invalide après effacement ;
- liens d'export expirés/refusés à la frontière exacte.

Utiliser des verrous/transactions PostgreSQL explicites pour garantir un résultat déterministe.

## OpenAPI et client

- Décrire uniquement les endpoints nécessaires dans `packages/contracts/openapi/v1.json`.
- Customer bearer uniquement.
- Problems partagés et réponses sans PII superflue.
- Régénérer `@fideleo/api-client` deux fois sans diff.
- Compatibilité v1 FID-17 verte.

## Non-régression

Préserver :
- FID-21 Staff/RBAC ;
- FID-22 RLS ;
- FID-23 Customer/session ;
- FID-24 Membership ;
- FID-25 Consent append-only ;
- FID-26 QR/token/contexte.

Aucune modification des migrations 0001..0009. FID-27 utilise uniquement une migration additive `0010_*` si du schéma est nécessaire.

## Hors périmètre

- Loyalty/points/visites/ledger/rewards non encore implémentés ; ne pas les inventer.
- Campagnes/automations/Customer 360/POS.
- Infrastructure complète de backup/restore, stockage objet ou DLP si absente.
- Paiement/wallet/Missions/Collections/Parrainage/Kafka/outbox/microservices.

## Validation attendue

- DB PostgreSQL réelle : migration, privilèges, isolation, idempotence, concurrence, replay journal.
- Tests export borné à un seul Customer.
- Test lien expiré inaccessible.
- Test PII absente après effacement et après replay post-restore simulé.
- Test QR/session/comportements Customer CLOSED.
- Non-régression FID-21..FID-26.
- OpenAPI/client stable.
- secret scan, architecture boundaries, lint/typecheck/format, `pnpm check`, `pnpm build`, probes.
- migrations 0001..0010 sur base vierge + second migrate/status `pending=[]`.
- CI GitHub PostgreSQL 18 + Redis 7.

## État initial

Préparation uniquement. Aucune implémentation FID-27 n'a encore été faite sur cette branche.
