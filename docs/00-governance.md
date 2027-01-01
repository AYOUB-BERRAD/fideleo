# 00 — Référentiel Fideleo et audit

## Baseline du 13 septembre 2026
Responsable produit et décisions : Mahir jusqu'au 15 décembre 2026, puis ayoub, propriétaire du dépôt `AYOUB-BERRAD/fideleo` depuis cette date. Réalisation assistée par Codex et Claude. Aucune affectation automatique à une équipe historique de QlikTable.
Nom public : « Fideleoo », domaine prévu `fideleoo.ma` (décision d'ayoub du 1er janvier 2027, FID-113). « Fideleo » reste le nom technique du dépôt, des paquets et de la documentation.
Cette baseline formalise la demande courante, prioritaire sur toute conversation antérieure. Les décisions utilisateur sont acceptées ; les choix complémentaires sont des ADR proposés, explicitement identifiés. Un document publié n’équivaut pas à une validation de toutes les propositions.

## Audit effectué avant création
| Objet | Résultat observé | Action |
|---|---|---|
| Site Atlassian | qliktable.atlassian.net, Jira et Confluence accessibles en lecture/écriture | Réutiliser le site |
| Jira | Un projet visible : QLIK / QlikTable ; 63 tickets, dont 8 Epics | Préserver les tickets et leurs clés |
| Board | QLIK board, ID 1, type team-managed | Aucun nouveau board dans QLIK |
| Confluence | REST / Restaurant Platform : 23 pages ; SD : 4 pages ; un espace personnel | Ne pas réécrire ces référentiels |
| Recherche Fideleo/Fidelio | Aucun ticket ni page trouvé dans les résultats accessibles | Création d’un espace dédié FID / Fideleo |
| GitHub | Aucun compte installé ni dépôt retourné | Structure locale préparée ; aucune publication distante affirmée |

Audit limité aux ressources visibles par le compte connecté. Les inventaires QLIK, REST et SD ont atteint leur dernière page. Les contenus privés invisibles ne peuvent pas être exclus. QLIK-63 concerne déjà un QR d’avis Google pour QlikTable : besoin voisin, produit distinct ; pas de duplication ni modification de ce ticket.

## Sources de vérité
Confluence FID : vision, exigences, modèles, ADR, validation. Jira Fideleo : travail, dépendances, bugs, recette. GitHub Fideleo : code, migrations, contrats API, tests et snapshots documentaires liés à Confluence. Ne pas utiliser les Issues GitHub comme second backlog.
Identifiants stables : EP-01… pour les Epics préparés, US-001… pour les items préparés. Ce sont des références de spécification, pas des clés Jira. Le manifeste d’import conservera la correspondance vers les véritables clés après création.

## Workflow proposé
Backlog → Ready → In Progress → Code Review → Ready for Test → Done. Rework retourne à In Progress. Blocked est un indicateur avec motif et dépendance ; aucun ticket n’est Done sur simple génération de code.
Definition of Ready : périmètre clair, contrat et règles identifiés, dépendances connues, critères testables, ADR bloquants acceptés.
Definition of Done : revue du diff, critères démontrés, tests pertinents, contrôles tenant/idempotence si concernés, migration et rollback documentés, doc/API cohérentes, aucune donnée sensible dans les logs, démonstration en environnement de recette.

## Prévention des doublons
Avant import : relire les projets, chercher nom Fideleo/Fidelio et label fideleo, puis rechercher les IDs stables dans titre/description. Réutiliser les objets compatibles ; signaler les conflits. Créer les Epics avant les enfants ; persister chaque clé immédiatement. Après timeout, rechercher l’ID stable avant toute nouvelle création. Comparer et ajouter les liens de dépendance existants, sans les répéter.
Ne pas déplacer ou renommer des éléments QlikTable. La création d’un projet Jira Software n’est pas exposée par l’intégration consultée : le backlog reste prêt à publier dans un projet dédié, non créé à ce stade.

## Changements et validations
Toute décision structurante suit un ADR : contexte, options, décision, statut, conséquences, validation, condition de réexamen. Ne jamais transformer un ADR proposé en accepté sans décision du responsable produit (ayoub depuis le 15 décembre 2026 ; les ADR acceptés avant cette date l'ont été par Mahir). Un changement de scope, d’isolation, de ledger, de fournisseur d’identité, d’hébergement ou d’usage IA nécessite un ADR. Les lots sont un ordre de développement ; V1 reste la cible complète décrite dans Scope V1.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3244034
