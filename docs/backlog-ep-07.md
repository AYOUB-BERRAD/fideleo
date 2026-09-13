# EP-07 — Tiers, challenges et streaks

## Objectif
Les mécanismes d’engagement récompensent des activités validées sans Missions.

**Lot :** L4. **ID stable :** EP-07. **Statut :** prêt à importer, non créé dans Jira.

## US-029 — Calculer et afficher les tiers historisés

### Identifiant de reprise
US-029 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-07.

### Contexte et résultat
Les mécanismes d’engagement récompensent des activités validées sans Missions.

### Exigences
- Seuils/fenêtres versionnés
- Unités qualifiantes distinctes du solde disponible
- Réévaluation et droits

### Critères d’acceptation
- [ ] Consommer une reward ne réduit pas unités qualifiantes
- [ ] Retour corrige l’éligibilité selon règle
- [ ] Replay du changement de tier ne double pas le grant

### Dépendances bloquantes
US-015, US-018, US-019, US-022

### Références
Confluence : 02-scope. Écrans : C11, B11.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-030 — Configurer et calculer les challenges datés

### Identifiant de reprise
US-030 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-07.

### Contexte et résultat
Les mécanismes d’engagement récompensent des activités validées sans Missions.

### Exigences
- Objectifs sur activités valides
- Contributions dédupliquées
- Bonus non récursif

### Critères d’acceptation
- [ ] Une activité contribue une seule fois
- [ ] Gain bonus ne se qualifie pas comme visite
- [ ] Challenge hors période n’accorde pas de droit

### Dépendances bloquantes
US-015, US-018, US-019, US-022

### Références
Confluence : 02-scope. Écrans : C12, B12.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-031 — Calculer les streaks en calendrier local

### Identifiant de reprise
US-031 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-07.

### Contexte et résultat
Les mécanismes d’engagement récompensent des activités validées sans Missions.

### Exigences
- Périodes jour/semaine et timezone
- Retard toléré versionné
- Historique et ruptures

### Critères d’acceptation
- [ ] Deux visites dans une période comptent un succès
- [ ] Tests passage DST et semaine lundi passent
- [ ] Retour et événement tardif recalculent sans double bonus

### Dépendances bloquantes
US-015, US-018, US-019, US-022

### Références
Confluence : 02-scope. Écrans : C13, B12.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-032 — Intégrer les vues d’engagement et simulations

### Identifiant de reprise
US-032 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-07.

### Contexte et résultat
Les mécanismes d’engagement récompensent des activités validées sans Missions.

### Exigences
- Vues client explicables
- Business preview des règles
- Publication versionnée

### Critères d’acceptation
- [ ] Conditions et échéances affichées avant participation
- [ ] Simulation ne crédite pas le ledger
- [ ] Aucune section Missions, Collections ou Parrainage introduite

### Dépendances bloquantes
US-005, US-029, US-030, US-031

### Références
Confluence : 09-screens. Écrans : C11, C12, C13, B11, B12.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3244138
