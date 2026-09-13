# État de reprise Fideleo

## Disponible
- Référentiel Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/overview
- 50 pages, dont accueil, 13 ADR et backlog détaillé.
- ERD : 67 tables et 155 clés étrangères ; modèle logique proposé, pas des migrations exécutables.
- Écrans : 16 Client et 24 Business, tous couverts par le backlog.
- Backlog : 13 Epics, 56 Stories/Tasks, 165 dépendances sans cycle. IDs US/EP préparatoires, aucune clé Jira Fideleo créée.

## Blocages externes vérifiés après reset
- Jira expose uniquement QLIK / QlikTable. La création d’un projet Jira Software n’est pas exposée par l’intégration disponible. Un projet Fideleo dédié doit être rendu accessible ; ne pas détourner QLIK.
- GitHub retourne une liste vide de dépôts accessibles. Le dépôt cible Fideleo doit être connecté avant publication.

## Reprise sans doublons
Utiliser confluence-publication.json pour retrouver les pages, puis relire leur version courante avant modification. Utiliser les IDs stables backlog.json pour rapprocher les objets Jira avant création. Ne pas créer de tickets GitHub concurrents au backlog Jira.

## Vérifications du code
Consulter VERIFICATION.md pour distinguer les contrôles réellement exécutés des gates métier encore à implémenter.
