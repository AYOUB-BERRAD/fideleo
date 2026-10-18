# FID-50 — US-037 · Livraison EMAIL durable, quotas et consentements

> **Handoff de développement — 11 octobre 2026**
>
> Jira : https://qliktable.atlassian.net/browse/FID-50 — `In Progress`.
> Repo : `mahirattar/fideleo`.
> Base immuable de démarrage : `main` / `519f19ce8d45393e8db3be854d93e5176bf7a760`.
> Branche préparée : `feature/FID-50-communications-delivery`.
> Parent : FID-9 (EP-09). Dépendances terminées : FID-31/US-018, FID-41/US-028, FID-49/US-036 ; réutiliser FID-25 et FID-47.
>
> **Décision non prise : fournisseur d'email / identité d'envoi / activation réelle ; ADR-009 global reste PROPOSÉ.** L'exception FID-49 ne concerne que la préparation interne. Le mandat actuel autorise uniquement la **Phase A**, socle provider-neutral offline avec simulateur sans réseau. Le Jira reste ouvert jusqu'à satisfaction de la livraison réelle après décisions explicites.

## 1. Reprise et garde-fous d'environnement

Lire, dans cet ordre : `AGENTS.md`, `CODEX_HANDOFF.md`, `docs/12-handoff.md`, ce fichier, le Jira FID-50, `docs/08-adrs.md`, `docs/adr-009.md`, `docs/adr-009-fid-49-internal.md`, `docs/03-architecture.md`, `docs/04-domain.md`, `docs/06-security.md`, `docs/07-api.md`, `docs/09-screens.md`, puis seulement le code ciblé ci-dessous.

Dans VS Code / Ubuntu vérifier `git status --porcelain=v1`, branche courante, `git log -10 --oneline`, `git fetch origin` si disponible, `origin/main`, branche de développement et worktrees. **Ne jamais effacer les modifications locales ni les fichiers hors suivi, y compris anciens `5432` / `6379`, ne jamais checkout/reset/stash destructeur.** Si le workspace principal est sale, employer un worktree neuf pour FID-50 depuis la branche préparée. Ne modifier ni `main`, ni le worktree Gemini, ni FID-76 / PR #26.

La branche existe déjà sur GitHub à partir de `519f19ce8d45393e8db3be854d93e5176bf7a760`. S'il y a de nouveaux commits sur `main` : le signaler et réconcilier proprement avant implémentation, sans réécriture historique.

Sources code initiales :
- `packages/database/migrations/0045_fid_49_internal_campaigns.sql` — version/audience gelée, états DRAFT/APPROVED/SCHEDULED/PREPARED/PAUSED, destinataires pseudonymes, audit interne. **Immuable**.
- `packages/database/src/campaigns.ts` et `apps/api/src/campaigns.controller.ts` — lecture/sauvegarde/approbation/préparation, rôles.
- `apps/worker/src/main.ts` — boucle et observabilité ; `apps/worker/src/outbox-dispatcher.ts`, `packages/database/src/outbox*` — mécanismes durables déjà livrés en FID-31.
- `packages/database/src/consents.ts`, `packages/domain/src/consents/consent.ts` — historique du consentement EMAIL append-only.
- `packages/domain/src/tenancy/staff-access.ts` — matrice des permissions, ne pas étendre implicitement les rôles.
- `packages/contracts/src/campaigns.ts` et `packages/contracts/openapi/v1.json`, `apps/business/app/campaigns/` — contrats et B14.

## 2. Périmètre réellement autorisé

### Phase A — implémenter sur cette branche

Construire des **fondations de delivery durable mais désactivées et sans aucun appel à un fournisseur** :

1. Un port `EmailDeliveryProvider` neutre avec concepts explicites : clé d'idempotence fournisseur, `send` ou intention de livraison, `lookup/reconcile` pour état ambigu, identifiant événement de callback et statut observé ; fournir un **Fake/Simulator déterministe et sans réseau uniquement** pour tests. Aucun adaptateur live, credential ou URL externe.
2. Projections/états et tentatives durables PostgreSQL bornées par tenant, Membership, campagne et version. Ne pas transformer FID-49 `PREPARED` en `SENT`. Maintenir `delivery=NOT_CONFIGURED` côté capacités publiques tant qu'il n'existe pas de fournisseur explicitement autorisé.
3. Claim worker borné et idempotent ; leases + fencing token, retries et crash/restart sûrs, transition atomique, état `UNKNOWN/UNCERTAIN` sur timeout ambigu sans retry aveugle. Pas de garantie « exactly once réseau » proclamée.
4. Admission control transactionnel des quotas **transverses entre campagnes du même tenant et du même membre pour EMAIL**, sans dépendance Redis comme source de vérité. Modèle de politique **configurable et inactif par défaut**, sans figer ni activer les valeurs encore proposées dans ADR-009 (1/jour, 3/7 jours et silence 21h–9h). Ces valeurs peuvent servir de fixtures de tests, **pas** de décision produit.
5. Quiet hours à partir du fuseau IANA tenant/campagne déjà disponible ou d'une valeur configurée explicitement ; aucun calcul simpliste sur offset fixe. Tester limites, changements DST, heures répétées/inexistantes et report durable ; fail-closed si le fuseau ou la politique est absent/invalide.
6. Point de contrôle de consentement et d'éligibilité tenant-scoped fraîche : `consent_decision` dernière `decision_sequence`, EMAIL GRANTED uniquement, Customer/Membership ACTIVE, versions/approbations Staff toujours autorisées, périmètre magasins courant, campagne non pausée/non invalidée. **Préparation FID-49 ne constitue jamais une autorisation d'envoi.**
7. Statuts de remise et callbacks au niveau domaine/données/test harness seulement, avec déduplication et possibilité de rapprochement ; ne pas exposer de webhook public sans modèle de signature/contrat fournisseur validé. `ACCEPTED` / `DELIVERED` / `BOUNCED` éventuels sont des états de preuve distincts, jamais des suppositions.
8. Instrumentation utile : métriques agrégées de `queued`, `ready`, `blocked`, `unknown`, `reconciled`, délais/retries et causes sans PII ; pas de contenu, adresse, Customer global ID ou credentials dans les logs.
9. Éventuelle projection B15 minimale si indispensable aux vérifications, mais **ne pas implémenter FID-54 / les tableaux de campagne complets**. Ne pas divulguer Membership IDs ni compteurs d'éligibilité privés au Marketing par effet de bord.

### Phase B — GATE FERMÉ (ne pas implémenter d'effet externe)

Ne pas choisir silencieusement ni brancher Brevo, SES, Resend, SMTP, SMS, push, webhook live ou abonnement. Ne pas produire de message réel, envoyer vers des destinataires de test non explicitement autorisés, ni souscrire/acheter/héberger/déployer.

Nécessite une décision utilisateur distincte sur :
- fournisseur et contrat réel d'idempotence/lookup et de callbacks signés ;
- identité domaine/from et politique d'opt-out ;
- valeurs par défaut des quotas et heures silencieuses, fuseau, exceptions, rétention ;
- environnement de test et activation de livraison.
Après validation, une autre passe Codex pourra ajouter l'adaptateur live et les tests d'intégration sans changer rétroactivement le mandat de Phase A.

**Ne pas passer Jira FID-50 à Done avec une implémentation uniquement simulée.** Une PR de fondations peut néanmoins être prête à fusionner après revue, selon décision ChatGPT.

## 3. Règles fortes et points de sécurité à démontrer

- **Tenant** : une Membership, campagne, tentative, quota, receipt, audit ou callback d'un tenant ne peut être visible/utilisable depuis un autre tenant. **Aucune liste Customer globale** ni identité navigable inter-enseignes.
- **Consentement** : `UNSET` et `DENIED` bloquent ; révocation après scheduling/approval/`PREPARED` bloque toute nouvelle admission. Un événement déjà accepté par un vrai fournisseur ne peut être « annulé » rétroactivement : distinguer in-flight/accepted dans le contrat, sans affirmation absolue mensongère.
- **Cap atomique multi-campagnes** : deux workers/futures campagnes prenant le même destinataire à l'instant limite ne peuvent consommer ensemble le dernier droit d'envoi. Concevoir reservation/commit/release sans double comptage ni amplification après rollback ; scope au moins (tenant, membership, channel). Tester l'isolation des caps entre tenants sans partager la Customer globale.
- **Risque transaction/réseau** : jamais prétendre qu'une transaction DB garantit l'exactly-once fournisseur. Les clés de requête fournisseur et la réconciliation doivent traiter timeout, crash après acceptation simulée et callback retardé. Un timeout est UNKNOWN, jamais « prêt à renvoyer » sans confirmation.
- **Sécurité SQL** : préférer fonctions bornées. Toute nouvelle table tenant-owned : FK composites tenant, RLS ENABLE + FORCE, policies sur contexte local, pas de privilège direct brut. SECURITY DEFINER explicitement justifié, `SET search_path=pg_catalog`, qualifications de schéma, REVOKE PUBLIC, tests role `fideleo_app` et `fideleo_worker`. Cross-tenant worker lit au maximum les identifiants opaques et applique la mutation via transaction bornée ; ne jamais faire fuiter adresses/sujets.
- **Immutabilité** : migrations 0001–0046 déjà appliquées interdites en édition ; nouvelle migration additive, version suivante après 0046. Garder FID-47/48/49, FID-42/46, POS et outbox stables. Les appels simulateur ne modifient aucun vrai canal réseau.
- **Privacy** : aucune destination/email en clair persistée dans tentatives, logs, metrics, exceptions, erreurs ni traces ; pour Phase A le simulateur peut identifier par UUID opaque. Gérer fermeture/effacement qui survient pendant un lease.
- **Permissions** : réutiliser `campaigns.approve`/`campaigns.send` existantes, ne pas élargir MANAGER/CASHIER/ANALYST ; vérifier Owner/Marketing et scope plutôt que faire confiance aux claims de token ou au front-end.
- **Time** : UTC pour instants stockés, IANA pour quiet hours et localisation. Préserver le correctif DST de FID-49 / PR #45.

## 4. Matrice de tests minimale

1. Sans décision de fournisseur/politique : livraison externe **désactivée** ; aucun client HTTP/SMTP/transport live instancié, `delivery=NOT_CONFIGURED` ; aucun état SENT/DELIVERED simulé exposé comme réel.
2. Retrait EMAIL à T après scheduling/`PREPARED` et avant l'admission : refus sans consommation de quota ; répétition avec deux workers.
3. Customer CLOSED/erased, Membership SUSPENDED/CLOSED, Staff revoke, store scope retiré avant claim ou après attente du verrou : aucun nouvel effet.
4. Deux campagnes concurrentes, même Membership, dernier slot de cap = 1 : un seul passe. Cas rollback, lease perdu, timeout puis reprise sans second débit de cap.
5. Heures silencieuses sur les deux bords inclus/exclus ; zones DST Europe/Paris et Africa/Casablanca, répétition/non-existence et fuseau incorrect → attente/refus sans envoi.
6. Fake provider : résultat ACCEPTED suivi d'un timeout, crash avant ACK, deux appels idem `providerKey`, reconcile et callback dupliqué ; aucune deuxième émission.
7. Callbacks en désordre/dupliqués/brouillés : état observé ne régresse pas, pas de DELIVERED fictif, pas de PII dans corps d'erreur/log.
8. Tenant A/B avec Membership UUID connue ; RLS FORCE/rôle SQL et limite fonction `SECURITY DEFINER`.
9. Simulateur strict sans effet réseau, sans dépendance payante ; absence d'exfiltration par API, B14, B15 éventuel, outbox et observabilité.
10. Migration fraîche `0001→latest`, upgrade depuis `0046`, second passage `migrate` idempotent, statut sans pending, checksums historiques inchangés.
11. Node 24.19.0 + pnpm 10.34.5 : `pnpm install --frozen-lockfile`, `pnpm check`, `pnpm build` séquentiels. OpenAPI compatibility, client généré, tests API/DB/worker/navigateur concernés. Si sandbox refuse Docker ou ports : distinguer tests locaux bloqués et CI réels sans maquiller l'échec.

## 5. Handoff d'exécution / livraison

Workflow classique strict :
1. Codex VS Code implémente **uniquement Phase A** dans `feature/FID-50-communications-delivery`, récupérée de GitHub.
2. Codex : tests + migration + auto-review, corrige les findings pertinents, commit/push, ouvre **PR non-draft** vers `main`. Ne pas merger.
3. Retour final avec : fichier/SHAs, migrations, modèle de quota et status, couverture concurrence/consent/privacy, tests chiffrés, CI **au même SHA**, PR, limites de Phase B, decisions encore ouvertes. Ne pas inventer de validation WorkOS/fournisseur.
4. ChatGPT : revue indépendante ici, questions/fixes, CI et merge éventuel, commentaire Jira. Ne pas passer FID-50 Done sans Phase B.
5. Prochaine US après vraie clôture de FID-50 : FID-51 / US-038, à préparer automatiquement **dans la conversation** après l'étape précédente, sans automatisme de déploiement ni de merge.

Interdictions permanentes : aucun paiement/wallet/missions/collections/parrainage, aucun nouvel app/provider externe, pas de Kafka/Kubernetes/microservice, pas d'ADR auto-acceptée, pas de modification Jira par Codex, pas de déploiement. Ne pas modifier FID-76 ni sa PR #26.

## 7. État d'implémentation Phase A

Implémenté sur `feature/FID-50-communications-delivery` : port EMAIL provider-neutral à identifiants opaques, simulateur déterministe sans réseau, provider runtime désactivé, tentatives/réservations/observations PostgreSQL, claim borné avec lease et fencing, état `UNKNOWN` et réconciliation avant toute nouvelle intention, callback interne dédupliqué sans route HTTP, admission transactionnelle avec relecture du consentement et des droits, quotas transverses par `(tenant, Membership, EMAIL)` et quiet hours IANA.

Une perte de lease/fencing PostgreSQL `P5002` est isolée au claim devenu obsolète : le batch poursuit les autres claims, sans nouvel envoi aveugle. Toute autre erreur SQL reste bloquante et remonte à la boucle du worker.

Les migrations additives sont `0047_fid_50_communications_delivery.sql` et `0048_fid_50_delivery_claim_conflict.sql`. `0048` corrige sans réécrire `0047` l'ambiguïté PL/pgSQL de la clause de conflit du claim borné. Aucune migration 0001–0047 n'a été modifiée. La politique est absente/inactive par défaut ; les valeurs 1/jour, 3/7 jours et 21h–9h ne sont utilisées que par les fixtures PostgreSQL. Le contrat Campaign public reste `delivery=NOT_CONFIGURED`, aucun état `SENT` n'est créé et aucun adaptateur SMTP/HTTP/provider n'existe.

Restent explicitement hors Phase A et non décidés : fournisseur réel et garanties idempotence/lookup/callback signé, identité d'envoi et opt-out, valeurs produit des quotas/quiet hours/fuseau/rétention, environnement de test autorisé et activation réelle. FID-50 doit rester ouvert tant que cette Phase B n'est pas décidée et livrée.

Reprise du 18 octobre 2026 : l'échec CI du SHA `ba39d25` venait d'une fixture navigateur B10
qui fixait une expiration QR en 2099 et faisait déborder le délai Chromium. La fixture utilise
désormais une expiration relative de cinq minutes, sans changement du comportement de production.
Sur une base PostgreSQL dédiée et fraîche, `pnpm check` passe 167 fichiers / 1 136 tests, les
91 scénarios navigateur passent et les 12 builds du monorepo passent après installation frozen et
migrations 0001→0048 rejouées sans pending.

## 6. Checklist de compte rendu Codex

- SHA exact `main` de base et SHA final branche ; fichiers/migrations touchés.
- Preuves RLS/permissions/idempotence, quotas multi-campagnes, frontières quiet hours/DST, consentement retiré, fermeture/effacement, provider UNKNOWN, callback dédoublé.
- Tests unitaires / PostgreSQL / API / worker / navigateur réellement exécutés ; `pnpm check` / `pnpm build` / OpenAPI/client, logs/CI.
- PR ouverte non-draft et SHA exact, zéro thread P1/P2 restant.
- **Confirmation absence d'appel réseau réel et `delivery=NOT_CONFIGURED`**.
- Liste des décisions métier et fournisseur Phase B requises et risque résiduel.
