# FID-49 — Campagnes internes

## Sources et autorisation

- Jira FID-49 / US-036, EP-09 L5 : contenu versionné, audience figée, preview sans envoi,
  approbation et programmation. Modifier le contenu invalide l'approbation ; aucune campagne
  non approuvée ne démarre ; le gel d'audience ne contourne pas un retrait de consentement.
- Sources déjà lues : https://qliktable.atlassian.net/browse/FID-49 et
  https://qliktable.atlassian.net/wiki/spaces/FID/pages/3244158 ; B14/docs09 ; ERD Campaigns.
- [Exception locale acceptée](../../adr-009-fid-49-internal.md) : moteur interne uniquement.
  ADR-009 global reste proposé. Aucun envoi, fournisseur, coût nouveau ou déploiement autorisé.
- Branche `feature/FID-49-internal-campaigns`, base locale `379c48662555a6dc6fa74daf675e833758b57408`.
  Main distant relu : `527f5af446e0a0cab6fe8b4f1f7380f2461ab364` ; aucune branche distante FID-49/50.
  FID-47/48 et correctifs tiers sont des dépendances locales préservées, pas tous mergés sur main.

## Invariants et plan

- EMAIL en texte simple ; versions immuables, contrôle de révision concurrente, preview sans
  effet, audience figée atomiquement à l'approbation ; échéance incluse dans le contenu approuvé.
- Owner/Marketing seulement selon permissions existantes ; aucun ajout à Manager. Même
  autorisation de définition FID-47, notamment l'interdiction de filtrer tier/consentement pour
  Marketing. Aucun ID de destinataire, email ou décompte d'éligibilité exposé à Marketing.
- PostgreSQL fait foi pour programmation et préparation idempotente ; aucun adaptateur de
  livraison. Révocation Staff, scope, Customer CLOSED/erased, Membership et consentement relus.
- Tables tenant-scoped FORCE RLS, fonctions bornées et audit de métadonnées ; migrations additives.
- Tests locaux réels PostgreSQL/API, doubles WorkOS, contrats/client, navigateur ; migration
  fraîche/upgrade/rerun, frozen install offline, check/build, revue indépendante ChatGPT.
- Aucun nouveau credential, service hébergé, paiement, API IA/cartographique, achat, envoi réel,
  modification Jira/Confluence, push/PR/merge. Commit local et sauvegarde privée autorisés.

## Implémentation locale

- Migration additive `0045_fid_49_internal_campaigns.sql` : Campaign, versions, identifiants
  d'audience privés et audit de métadonnées. FORCE RLS et fonctions SECURITY DEFINER bornées ;
  aucun droit brut app/worker sur les destinataires. Les 44 migrations historiques sont inchangées.
- API Staff : liste, lecture, création idempotente par UUID, mise à jour sous `If-Match`, preview,
  approbation, programmation et pause. OpenAPI additif et client généré synchronisés.
- B14 `/campaigns` : composition en texte simple, date locale convertie en UTC, preview, audience
  globale datée et transitions explicites. Brouillon modifié ou conflit de version bloque les
  actions jusqu'à sauvegarde/relecture ; erreur d'accès ou changement de rôle/scope purge
  l'ancien contexte. L'empreinte `accessContext` est un signal d'invalidation, jamais un droit.
- Sélecteur d'audience FID-47 partagé : mêmes définitions et mêmes limites d'accès. Une source
  de tiers indisponible fait échouer preview/approbation. Approbation atomique sur snapshot
  REPEATABLE READ, maximum technique de 1 000 candidats, échéance future dans les 366 jours.
  Ce plafond technique n'est ni un quota commercial ni une décision globale ADR-009.
- L'audience exposée reste un nombre de candidats, indépendant du consentement de livraison.
  Seuls les identifiants Membership actifs sont gelés, sans email. Aucun décompte PREPARED /
  EXCLUDED n'est exposé, et PREPARED reste uniforme même si aucun destinataire n'est éligible.
- Worker sans fournisseur : découverte opaque puis transaction READ COMMITTED unique par
  campagne, verrouillage déterministe des autorités, Customer et Membership, nouvelle lecture
  des consentements après les verrous. Vérification de révision après verrouillage, double worker
  idempotent, rollback/reprise durable ; aucune lease intermédiaire ne peut autoriser un envoi.
- Révocation Staff/scope invalide la préparation. Fermeture/effacement Customer et sortie du
  lifecycle Membership suppriment atomiquement les identifiants gelés, sans reconstruction dans
  cette audience. Un nouveau gel exclut les Customers fermés/effacés et les Memberships encore
  inactives ; une Membership réactivée peut légitimement y entrer. Audit des transitions sans
  contenu ni destinataires.

## Validation et preuves

- Node24.19.0, pnpm10.34.5, PostgreSQL18.6 et Chromium système. Séquence finale frozen install
  offline → `pnpm check` → `pnpm build` réussie sur une nouvelle base isolée.
- `pnpm check` : **1 057 tests /157 fichiers**, aucun échec ni erreur asynchrone ; secrets,
  architecture, OpenAPI/client reproductible, lint, types et format verts. Build : **12 tâches
  réussies**,9 en cache ; `/campaigns` et son proxy sont compilés.
- Chromium Business : **81 tests réussis**, dont12 B14. Parcours complet, texte sans exécution
  HTML, brouillon modifié, conflit412,401/403/404, ancienne réponse d'un autre tenant, mobile,
  invalidation du contexte rôle/magasins, pagination Campaign et curseur Segment refusé.
- FID-49 ajoute **32 tests Vitest** :26 API/PostgreSQL,4 contrats,2 migrations. Couverture des
  rôles et tenants, session révoquée, gel/version/date, reprise/double worker, retrait de
  consentement concomitant sous verrou réel, fermeture/effacement, rollback, droits SQL,
  source de tiers indisponible, plafond1 000 et absence d'appel fetch externe à la préparation.
- Migrations : fresh45, upgrade0044 avec données/fonctions/checksums préservés, rerun et statut
  sans pending. Les44 SQL historiques sont identiques octet pour octet. 0045 reste immuable.
- Fixtures Campaign isolées dans une base propre et nettoyées après chaque suite pour ne pas
  consommer le lot de backfill global d'un autre test. Fermeture naturelle des sessions avant
  suppression de cette base, sans forcer ni masquer d'erreur PostgreSQL.
- Revue indépendante : garde de source tier, purge du contexte lors des paginations et solidité
  du test de statut corrigées. Aucun finding ouvert à la lecture finale ; verdict sur le SHA
  exact dans le dossier de preuves.
- Preuves : `/workspace/fideleo-fid49-evidence-2026-10-05/`, dont `final-check-sixth.log`,
  `final-build-first.log` et `browser-full-final.log`. Échecs initiaux corrigés conservés ;
  `HANDOFF.txt` indique le commit, la revue finale et la sauvegarde.

## Limites et reprise

- Périmètre interne seulement : aucun provider branché, email/SMS/push envoyé, webhook de
  livraison, délivrabilité ou recette de fournisseur réel. FID-49/US-036 n'est pas déclaré
  entièrement livré au sens d'un démarrage d'envoi réel ; FID-50 et le gate V1 restent distincts.
- `PREPARED` est une preuve de préparation datée, pas une autorisation future de livraison.
  FID-50 devra relire droits, lifecycle et consentement juste avant l'effet externe.
- WorkOS réel non validé ; les tests authentifiés utilisent un double d'identité et PostgreSQL
  réel. L'UI est exercée sous Chromium avec API simulée. Aucun nouveau credential demandé.
- Revue indépendante Codex/ChatGPT ; Gemini/Antigravity indisponible, non utilisé.
- Aucun push, PR, merge, déploiement, publication, changement Jira/Confluence, achat,
  abonnement ou modification de facturation. ADR-009 global reste proposé. Les coûts du forfait
  existant ne sont pas connus et aucune gratuité n'est affirmée.
- Base locale FID-47/48/73 et correctifs préservée ; réconcilier avec main avant toute livraison
  distante ultérieure. Pause fonctionnelle par campagne ; aucune down migration destructive.
- Migration 0045 appliquée et immuable :
  SHA256 `42374f7fcc06cbabd596d7c09b20113e9e33b5f8b850efa26f93ed9d8790d02b`.
