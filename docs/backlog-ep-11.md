# EP-11 — Analytics et churn explicable

## Objectif
Les indicateurs sont définis, datés et reproductibles à partir des données du tenant.

**Lot :** L6. **ID stable :** EP-11. **Statut :** prêt à importer, non créé dans Jira.

## US-046 — Construire les agrégats et définitions KPI

### Identifiant de reprise
US-046 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-11.

### Contexte et résultat
Les indicateurs sont définis, datés et reproductibles à partir des données du tenant.

### Exigences
- Agrégats PostgreSQL et watermarks
- Membres uniques et cohorte mature
- Reconstruction après replay

### Critères d’acceptation
- [ ] Retour 30j exclut cohortes non matures
- [ ] Somme de magasins n’est pas présentée comme unique tenant sans déduplication
- [ ] Rebuild reproduit mêmes KPI sur fixture

### Dépendances bloquantes
US-018, US-019, US-033, US-041

### Références
Confluence : 01-vision. Écrans : Transverse / technique.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-047 — Calculer le score churn et expliquer ses facteurs

### Identifiant de reprise
US-047 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-11.

### Contexte et résultat
Les indicateurs sont définis, datés et reproductibles à partir des données du tenant.

### Exigences
- Heuristique documentée et versionnée
- Seuil de données suffisant
- Reasons, asOf, UNKNOWN

### Critères d’acceptation
- [ ] Membre sans historique affiche UNKNOWN
- [ ] Score calculé avec données postérieures à asOf interdit
- [ ] Facteurs exposés reconstruisent le score sans prétendre probabilité

### Dépendances bloquantes
US-046

### Références
Confluence : 04-domain. Écrans : B07.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-048 — Livrer dashboards Business et analytics multi-store

### Identifiant de reprise
US-048 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-11.

### Contexte et résultat
Les indicateurs sont définis, datés et reproductibles à partir des données du tenant.

### Exigences
- Filtre date/store et définitions
- Cohortes, rewards, fidélité et risque
- Export agrégé

### Critères d’acceptation
- [ ] Store non autorisé exclu des graphes et exports
- [ ] AsOf/retard et formule visibles
- [ ] Graphes n’affichent pas des données de démonstration comme réelles

### Dépendances bloquantes
US-005, US-046, US-047

### Références
Confluence : 09-screens. Écrans : B02, B18.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3473457
