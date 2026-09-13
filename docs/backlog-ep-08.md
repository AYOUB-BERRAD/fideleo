# EP-08 — Customer 360 et segmentation

## Objectif
Le commerçant comprend ses clients dans son périmètre autorisé.

**Lot :** L5. **ID stable :** EP-08. **Statut :** prêt à importer, non créé dans Jira.

## US-033 — Construire Customer 360 avec projection tenant

### Identifiant de reprise
US-033 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-08.

### Contexte et résultat
Le commerçant comprend ses clients dans son périmètre autorisé.

### Exigences
- Profil minimal, timeline, soldes et niveaux
- Notes staff autorisées
- AsOf sur projections

### Critères d’acceptation
- [ ] B ne peut pas trouver un membre exclusif de A
- [ ] Cashier voit uniquement champs minimum
- [ ] Projection en retard est signalée et jamais utilisée pour débit

### Dépendances bloquantes
US-009, US-012, US-018, US-026

### Références
Confluence : 04-domain. Écrans : B06, B07.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-034 — Créer les segments et leurs prévisualisations

### Identifiant de reprise
US-034 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-08.

### Contexte et résultat
Le commerçant comprend ses clients dans son périmètre autorisé.

### Exigences
- DSL typée et filtres autorisés
- Taille estimée et preview paginée
- Scope magasins

### Critères d’acceptation
- [ ] Filtre SQL arbitraire rejeté
- [ ] Preview ne retourne aucun membre hors scope
- [ ] Segment vide accepté sans envoi fictif

### Dépendances bloquantes
US-033

### Références
Confluence : 07-api. Écrans : B13.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-035 — Sécuriser notes, exports et historique CRM

### Identifiant de reprise
US-035 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-08.

### Contexte et résultat
Le commerçant comprend ses clients dans son périmètre autorisé.

### Exigences
- Audit lecture/export sensible
- Exports async avec permission
- Rétention et minimisation

### Critères d’acceptation
- [ ] Analyst ne peut exporter des contacts nominativement
- [ ] Permissions retirées empêchent téléchargement en attente
- [ ] Les URLs et logs ne contiennent pas de PII

### Dépendances bloquantes
US-014, US-033, US-034

### Références
Confluence : 06-security. Écrans : B07, B23.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3539054
