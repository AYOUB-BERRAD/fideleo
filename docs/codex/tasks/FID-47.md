# FID-47 — Segments et prévisualisations

## Périmètre et décisions acceptées

- Base : main `527f5af446e0a0cab6fe8b4f1f7380f2461ab364`, PR41 FID-46 mergée.
- Branche locale : `feature/FID-47-segments-preview`. Aucune branche distante FID-47 retrouvée.
- Jira FID-47/US-034, parent FID-8 : DSL typée, preview paginée/taille, scope magasin, sauvegarde ; SQL libre rejeté, vide accepté sans envoi.
- Mahir a validé explicitement le 5 octobre 2026 les six familles de filtres (statut, adhésion, récence/fréquence, tier, consentement email) et le rattachement magasin par activité qualifiante acceptée dans les 365 derniers jours, métriques limitées aux magasins autorisés.
- Les règles FID-46/Staff restent en vigueur : Owner/Manager allStores CRM ; Manager restreint minimal ; Marketing agrégats seuls, aucun membershipId ; Cashier/Analyst refusés sur B13. Aucun changement de permissionsByRole.
- Tier/consentement filtrables seulement par Owner/Manager allStores : contrôler aussi les inférences via count/appartenance et les définitions sauvegardées. Jamais de copie PII dans les segments.
- Le rattachement365j et la fenêtre métrique sont indépendants ; un membre rattaché mais sans activité30j reste sélectionnable. Un fait partiellement compensé compte une fois, totalement compensé zéro ; pas de bonus/replay compté comme visite.
- Sources : EP-08 https://qliktable.atlassian.net/wiki/spaces/FID/pages/3539054 ; B13/docs09 ; API Guidelines ; ERD Campaigns ; ADR005/006/008/011 acceptés. ADR009 n’est pas un gate d’une preview sans envoi.

## Contrat et choix d’implémentation

- DSL v1 : AND de six règles maximum, une par famille ; stores explicites (1–50) ou périmètre tenant si allStores ; dates ISO UTC, fenêtres bornées 1–3650jours. Champs/opérateurs inconnus refusés.
- GET/POST /tenants/{tenantId}/segments ; GET/PUT /{id} avec ETag/If-Match ; POST /preview ; GET /capabilities pour magasins et catalogue publié de tiers, sans accorder programs.publish au Manager.
- Segment courant + révisions append-only auditées, sauvegarde atomique avec auteur actif et scopes revalidés sous verrou ; historique de définitions sans audience ni coordonnées.
- Preview sur snapshot PostgreSQL par requête, sans matérialisation ni effet métier. Pagination optimiste : windowAsOf des fenêtres fixé (freshness.asOf date la nouvelle lecture), empreinte de toute l’audience ordonnée/champs rendus recalculée ; conflit409 si le résultat change. Pas de snapshot PostgreSQL prétendument conservé entre requêtes. Curseurs bornés15min et liés aux critères/acteur/scope ; aucune pagination de membres pour Marketing.
- Consentement par dernière decision_sequence, UNSET distinct de DENIED ; droits/lifecycle actuels recontrôlés. Tier courant calculé via la source canonique Activity/Reversal/programme365j, jamais tier_assignment stale.
- Preview minimale ne retourne jamais email, note, Customer UUID global, solde ou faits opérationnels individuels. Le lien B07 conserve sa propre autorisation.
- Aucun envoi, campagne, export avancé, churn, partage inter-enseignes ou déploiement.

## Dépendances et migrations

- Nouvelles migrations additives0041/0042 ; 0001–0038 immuables. 0039fraîcheur FID46 et0040worker FID42 restent des correctifs locaux non mergés sur branches séparées, conservées avec FID72.
- Aucun appel à leurs nouvelles fonctions depuis FID47. La migration0041 introduit une lecture canonique partagée du tier, utilisée par le lecteur existant et le filtre de segments ; appliquer0041 avant ce code.
- 0042 ajoute les gardes SQL de la DSL et un trigger immuable sur les révisions. 0041 et0042 ont été appliquées, leurs fichiers sont désormais immuables.
- Compatibilité avec0039/0040 à vérifier sur bases isolées et dans les deux ordres ; ne pas réécrire les anciennes bases de test où le worker local utilisait0038.

## État et validation

Implémentation FID-47 autonome terminée localement sur main `527f5af`, sans publication. La branche d’intégration des correctifs FID-46/FID-42 reste séparée ; ses résultats et les SHAs de revue sont consignés dans le handoff de livraison.

- API, repository, DSL stricte, OpenAPI/client et B13 présents ; aucun changement de permissionsByRole. Les droits s’appliquent aussi aux prédicats/count et aux définitions sauvegardées.
- Réponses401/403/404 : purge du contexte protégé ;409 : retrait des résultats ;412 : conservation du brouillon. Dates ISO normalisées UTC et instants invalides/hors années1–9999 refusés.
- Tier : une seule décision canonique pour programme/version/quantité/niveau ; absence traitée explicitement. Test de publication avec COMMIT entre le premier SELECT réel et la lecture canonique.
- Tests réels couvrant retours partiels/complets, frontières temporelles, déduplication, indépendance des fenêtres, consentement tardif, tier historique obsolète, fermeture/effacement Customer, pagination, sauvegardes concurrentes et révocation Staff sous verrou.
- Node24.19.0 et pnpm10.34.5 vérifiés ; PostgreSQL18/Redis et Chromium locaux.
- Validation séquentielle frozen install → pnpm check → pnpm build : **939 tests /146 fichiers passent**, puis **12 tâches de build réussies**. Le check inclut secrets, architecture, contrats/client généré, lint, typecheck, tests et formatage.
- Migrations fraîches :40 au total sur la branche autonome ; upgrade depuis0038, rerun et statut sans pending passent. Les0001–0038 sont inchangées ;0041/0042 déjà appliquées restent immuables.
- Navigateur complet : **54 tests passent**, dont5 B13 desktop/mobile (édition/preview/save, agrégats Marketing,412/purge404,409/réponse tardive,403/retry/vide/indisponible).
- Le premier check global a signalé un défaut de registre OpenAPI FID-47 (ordre des codes et statuts manquants), corrigé puis revérifié. Son log est conservé séparément.
- Une exécution antérieure des régressions tiers sur la base sans correctif FID-42 a donné12 pass/1 échec40P01. Le succès global actuel ne résout pas ce défaut intermittent préexistant. La branche d’intégration doit qualifier le correctif0040 avec sa reproduction contrôlée du bug initial, sans masquer l’échec par des reruns.
- Revue indépendante Codex par /root/fid46_review : cohérence tier, purge404, validation/affichage des dates corrigés ; aucun finding produit bloquant à la dernière revue intermédiaire. Verdict final sur commits et preuves dans le handoff. Gemini/Antigravity non disponible/non utilisé.

## Intégration locale des correctifs

Branche `integration/FID-47-with-tier-fixes`, worktree `/workspace/fideleo-fid47-integrated`, créée depuis l’implémentation FID-47 autonome. Sources locales reprises : `cc9c7f1595b8f24aad3ee3c61f65b60aa6b1406e` (fraîcheur FID-46,0039) et `e0f7253f675b37993f1690637373b7a81ca89185` (worker FID-42,0040). Résolutions limitées aux listes/attentes des migrations et conservation des assertions historiques ; code produit des correctifs conservé.

- Séquence frozen install → pnpm check → pnpm build : **958 tests /148 fichiers**, puis **12 tâches de build**, réussis.
- Navigateur complet intégré : **55 tests réussis** après construction des packages locaux ; une tentative initiale avait échoué avant tout test faute de `@fideleo/ui-web` construit. Son log est conservé.
- Chaîne fraîche0001–0042 :42 migrations ; rerun/statut sans pending. Les42 fichiers SQL sont identiques octet par octet à leurs sources autorisées (38 de main,0039/0040 des correctifs,0041/0042 de FID-47).
- Compatibilité testée sur deux bases distinctes : FID-47 puis0039/0040, et0039/0040 puis FID-47. Checksums historiques, fonction timeline, données/révisions existantes préservés ; sauvegarde et preview compilées vérifiées. **39 tests API/tier/fraîcheur passent dans chaque ordre**.
- Le test contrôlé du worker reproduit40P01 sur0038 et vérifie le rollback atomique, puis applique la chaîne complète et vérifie le correctif. Il ne remplace pas cette preuve par un simple rerun d’un test intermittent.
- Correction d’une fixture héritée de0039 dans cette branche seulement : plusieurs appels `clock_timestamp()` pouvaient donner `updated_at < suspended_at` de quelques microsecondes. `statement_timestamp()` fixe un instant commun. L’échec initial38/39 du second ordre et la revalidation39/39 sont conservés séparément ; aucun fichier SQL changé.
- La revue indépendante finale de chaque SHA et les patches complets figurent dans le handoff. Les branches sources FID-46/FID-42/FID72 restent intactes.

## Livraison et limites

- Handoff de livraison : `/workspace/fideleo-fid47-final-2026-10-05/HANDOFF.txt` ; preuves autonomes et intégrées distinctes, patches, scripts de compatibilité et SHAs de revue.
- Checkpoint antérieur conservé : `/workspace/fideleo-fid47-checkpoint-2026-10-05/HANDOFF.txt`.
- WorkOS réel non validé ; authentificateur local dans les tests API. Les tests navigateur complets sont des tests de composants/parcours avec API simulée ; les tests API/PostgreSQL valident séparément les droits et les données réelles. Pas de benchmark de volumétrie production ; preview bornée à5s côté PostgreSQL.
- Correctifs FID-46/FID-42 et FID72 conservés dans leurs worktrees. Aucun push, PR, merge, changement Jira/Confluence ni déploiement autorisé ou effectué.
