# EP-04 — Moteur de fidélité et ledger

## Objectif
Les points/visites sont exacts, auditables et robustes aux retries.

**Lot :** L2. **ID stable :** EP-04. **Statut :** prêt à importer, non créé dans Jira.

## US-015 — Versionner et publier les programmes

### Identifiant de reprise
US-015 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-04.

### Contexte et résultat
Les points/visites sont exacts, auditables et robustes aux retries.

### Exigences
- Mode points ou visites
- Règles typées avec preview
- Protection des versions publiées

### Critères d’acceptation
- [ ] Une version publiée ne peut pas être modifiée
- [ ] Un tenant n’a qu’un programme actif V1
- [ ] Publication concurrente contrôlée par version

### Dépendances bloquantes
US-009, US-011

### Références
Confluence : 02-scope. Écrans : B09.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-016 — Enregistrer une activité et calculer les gains

### Identifiant de reprise
US-016 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-04.

### Contexte et résultat
Les points/visites sont exacts, auditables et robustes aux retries.

### Exigences
- Visite staff ou source POS normalisée
- Calcul règle versionnée et arrondi
- Source unique longue durée

### Critères d’acceptation
- [ ] Même source répétée crédite une seule fois
- [ ] Calcul identique sur replay de règle historique
- [ ] Quantité et devise POS invalides refusées

### Dépendances bloquantes
US-013, US-015, US-017, US-018

### Références
Confluence : 02-scope. Écrans : B04.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-017 — Implémenter le ledger append-only et les soldes

### Identifiant de reprise
US-017 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-04.

### Contexte et résultat
Les points/visites sont exacts, auditables et robustes aux retries.

### Exigences
- Écritures source et comptes unitaires
- Bigint et provenance
- Projection reconstruisible

### Critères d’acceptation
- [ ] UPDATE/DELETE/TRUNCATE du ledger par app échouent
- [ ] Reconstruction égale somme du ledger
- [ ] Opérations concurrentes ne perdent aucune écriture

### Dépendances bloquantes
US-002, US-009, US-015

### Références
Confluence : 05-data. Écrans : Transverse / technique.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-018 — Garantir idempotence, outbox et reprise des jobs

### Identifiant de reprise
US-018 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-04.

### Contexte et résultat
Les points/visites sont exacts, auditables et robustes aux retries.

### Exigences
- Commande et outbox atomiques
- Receipts consommateurs transactionnels
- Retries et lease dispatcher

### Critères d’acceptation
- [ ] Crash après commit avant enqueue est repris
- [ ] Double livraison ne crée aucun effet métier supplémentaire
- [ ] Même clé et corps différent retourne 409

### Dépendances bloquantes
US-004, US-017

### Références
Confluence : 03-architecture. Écrans : Transverse / technique.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-019 — Traiter retours, corrections et dettes de points

### Identifiant de reprise
US-019 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-04.

### Contexte et résultat
Les points/visites sont exacts, auditables et robustes aux retries.

### Exigences
- Compensations liées et motif obligatoire
- Retour partiel borné
- Dette après consommation expliquée

### Critères d’acceptation
- [ ] Deux retours cumulés ne dépassent pas la source
- [ ] Manager seul peut ajuster
- [ ] Retour après usage conserve l’historique et bloque dépense non couverte

### Dépendances bloquantes
US-016, US-017, US-018

### Références
Confluence : 02-scope. Écrans : B08, C07.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-020 — Appliquer expiration FIFO et reconstruire les comptes

### Identifiant de reprise
US-020 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-04.

### Contexte et résultat
Les points/visites sont exacts, auditables et robustes aux retries.

### Exigences
- Lots de gains, allocations et échéances
- Concurrence avec réservations
- Job de rapprochement

### Critères d’acceptation
- [ ] Un replay expiration ne double pas le débit
- [ ] Quantités réservées protégées jusqu’à fin du hold
- [ ] Reconstruction soldes et lots respecte retours partiels

### Dépendances bloquantes
US-017, US-018, US-019

### Références
Confluence : 05-data. Écrans : Transverse / technique.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3244116
