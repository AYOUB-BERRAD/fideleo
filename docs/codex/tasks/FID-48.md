# FID-48 — Gouvernance CRM, exports et audit

## Décisions et base

- Jira FID-48 / US-035 ; EP-08 https://qliktable.atlassian.net/wiki/spaces/FID/pages/3539054 ; écrans B07/B23, sécurité page3342338. Aucun changement Jira.
- Mahir délègue les choix courants le 5 octobre 2026 : implémenter les options minimales, sans nouvelles sollicitations, sans destruction ni engagement juridique. Les choix techniques ci-dessous appliquent cette délégation ; ils ne valident pas une conformité ou l'ADR-012.
- Branche isolée `feature/FID-48-crm-governance`, base locale `57548a17636de5a3b3dd9a39889db7e00d768b97` : FID47 + correctifs0039/0040. Ils ne sont pas mergés. Main distant vérifié `527f5af446e0a0cab6fe8b4f1f7380f2461ab364` ; FID27/FID46 intégrés.
- Préserver toutes les branches et preuves antérieures. Aucun push/PR/merge/Jira/déploiement, aucune purge de données réelles.

## Contrat retenu

- Export JSON minimal : membershipId, statut, joinedAt ; verifiedEmail seulement au plafond CRM Owner/Manager allStores et Customer ACTIVE. Aucun Customer UUID global, note, historique libre, solde ou credential. Autres rôles refusés ; permissionsByRole inchangé.
- Sélection d'une Membership B07 ou d'une version explicite de segment sauvegardé FID47. DSL figée dans le job, réutilisation du sélecteur canonique dans un snapshot unique ; rattachement365j aussi pour le Manager restreint exportant une fiche.
- Préparation asynchrone PostgreSQL/worker, jobs bornés et idempotents ; aucun fichier, audience ou email persisté. Téléchargement produit à la demande, état des données actuel et asOf explicite, distinct de preparedAt/count préparé. Recalcul borné, aucun assemblage des pages publiques.
- Plafond d'accès figé à la demande : droits/scopes/identité actifs relus et verrouillés à chaque étape. Changement de rôle/portée invalide le téléchargement ; une promotion ne l'enrichit pas. Téléchargement réservé au demandeur ; URLs opaques ne valent pas credentials.
- Accès à l'export expirant après600s par défaut, configurable60..86400s. C'est une limite de capacité technique, pas une durée légale de conservation ; aucun blob stocké. Compteurs/dates/DSL et IDs opaques restent des données gouvernées.
- B23 : Owner voit les métadonnées du journal tenant et jobs ; Manager seulement ses propres jobs. Aucun accès aux textes de révisions privées ; aucun nouveau droit Cashier/Marketing/Analyst.
- Auditer lectures CRM sensibles B06/B07 et preview CRM B13, mutations de notes et cycle d'export ; aucun email, recherche brute ni texte de note dans le journal. Audit livré dans la transaction de lecture ; échec audit = aucune donnée servie.
- Recherche email B06 en POST/body, jamais query string ; curseur sans email clair. GET historique reste pour recherche UUID ; email GET refusé (durcissement explicite).

## Conservation / effacement

- Paramètres de politique documentés et consultables, sans purge automatique et sans durée métier par défaut. Activation de suppression/archivage bloquée jusqu'à matrice et exploitation validées ; aucune conformité juridique revendiquée.
- Notes/révisions existantes conservées et privées comme FID46 ; fermeture/effacement masque les textes et empêche l'exposition d'email. Ne pas modifier les triggers immuables ni inventer une suppression d'historique. La purge irréversible du texte historique et sa restauration restent un gate explicite, pas un critère prétendument satisfait par le masquage.
- Export à la demande recontrôle Customer dans sa transaction : pas de fichier ancien pouvant ressusciter une PII après effacement. Ledger/consentement/journal FID27 restent intacts.

## Stratégie de validation

- Migrations additives fraîches/upgrade0042/rerun ; RLS FORCE/privilèges API-worker, audit immuable, préservation des anciennes données/checksums.
- Tests API/PostgreSQL réels : tenants/rôles/magasins, idempotence, queue/retry/worker, TTL, révocation/promotion, version du segment, fermeture/effacement/concurrence, limites, champs et absence de PII dans URLs/logs.
- Contrats/OpenAPI/client ; frozen install, check, build ; navigateur B07/B23 et régressions B06/B13. Revue indépendante ChatGPT autorisée ; Gemini/Antigravity indisponible, non utilisé.
- WorkOS réel, charge et production non validés par ces tests locaux. Résultats et limites précisés ci-dessous.

## État local et validation du 5 octobre 2026

- Implémentation minimale réalisée : migration additive 0043, repository/API/worker, B23, liens B07/B13, audit des lectures sensibles et recherche email POST, OpenAPI et client régénéré. ADR acceptés applicables : 001 (monolithe), 002 (identité/Membership), 005 (RLS), 011 (authentification). Aucun fournisseur ni changement d'ADR introduit.
- Node 24.19.0, pnpm 10.34.5, PostgreSQL 18, Redis local, Chromium système. Installation figée réussie avec le store local `/tmp/fideleo-pnpm-store` ; aucune modification du lockfile.
- `pnpm check` : **978 tests réussis dans 150 fichiers**, plus contrôles secrets, architecture, contrats/client, lint, types et format. Tests API sur PostgreSQL réel avec authentificateur de session de test ; aucun accès WorkOS réel revendiqué.
- `pnpm build` : **12 tâches réussies, dont 9 en cache** ; build Business/Next.js et API réussi. Séquence installation figée → check → build exécutée dans cet ordre.
- Migrations fraîches : **43 appliquées**, puis rerun et statut sans pending. Test upgrade depuis 0042 vérifie la conservation des notes/révisions privées et l'ajout du seul audit de métadonnées. Les 42 SQL historiques et le hash de 0043 après sa première application sont inchangés.
- Navigateur : **62 tests réussis**, couvrant B23, liens B07/B13, recherche POST et régressions Business. Tests de composants/parcours avec API simulée ; ce n'est pas une recette WorkOS intégrée.
- Scénarios FID-48 : droits et tenants, rattachement magasin, idempotence, exclusivité/reprise worker, expiration exacte, limite de taille/audience, révocation et promotion, version du segment, fermeture/effacement, concurrence après snapshot, rollback si audit échoue, Manager avec plus de 50 magasins, curseurs de dates impossibles retournant 422.
- Premier check global conservé : 960 réussites / 17 échecs sur les attentes historiques de migrations omettant 0043. Attentes actualisées sans retrait d'assertion métier ; nouveau passage complet vert. Premier navigateur : 61 réussites / 1 échec de fixture comptant la recherche POST comme une mutation de note ; fixture précisée puis 62 réussites.
- Preuves, logs initiaux et finaux, revue indépendante et livrables : `/workspace/fideleo-fid48-evidence-2026-10-05/`. Les 7 worktrees antérieurs et leurs SHAs, les 50 fichiers de livraison FID-47 et les 7 fichiers de préparation FID-48 sont vérifiés intacts. Main distant reste `527f5af446e0a0cab6fe8b4f1f7380f2461ab364` ; aucune ref FID-47/FID-48 distante retrouvée.

## Reprise, exploitation et limites

- Cette branche dépend de la base locale intégrée `57548a1`, comprenant FID-47 et les correctifs 0039/0040 non publiés. Ne pas appliquer son patch seul sur main ni présenter ces dépendances comme mergées.
- Toute nouvelle correction SQL utilise une migration supplémentaire ; ne pas modifier 0043 déjà appliquée. Repli applicatif envisageable sur la base précédente en conservant les tables/audits et les migrations appliquées ; aucun rollback destructif ni scénario de déploiement exécuté ici.
- En production, configurer un secret stable `CRM_CURSOR_SECRET` d'au moins 32 caractères et les bornes d'export avant démarrage. Un changement de secret invalide les curseurs de recherche existants. Les notes et révisions restent masquées, sans purge irréversible ; politique de conservation déclarée `PENDING_REVIEW`, suppression automatique désactivée.
- Aucune validation juridique, de restauration/purge, de charge ou de production ; ces gates restent ouverts. Gemini/Antigravity indisponible et non utilisé ; revue indépendante assurée par un agent ChatGPT/Codex.
- Aucun push, PR, merge, changement Jira/Confluence, déploiement ou publication. Le ticket Jira reste To Do ; ce résultat local ne vaut pas clôture du ticket.
