# EP-05 — Rewards, stocks et remises

## Objectif
Les récompenses sont compréhensibles et utilisables une seule fois.

**Lot :** L2. **ID stable :** EP-05. **Statut :** prêt à importer, non créé dans Jira.

## US-021 — Gérer catalogue, versions et stocks par magasin

### Identifiant de reprise
US-021 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-05.

### Contexte et résultat
Les récompenses sont compréhensibles et utilisables une seule fois.

### Exigences
- Conditions et coûts entiers
- Stocks bornés ou illimités
- Versions historiques

### Critères d’acceptation
- [ ] Prix points négatif refusé
- [ ] Version utilisée non effaçable
- [ ] Retrait de stock inférieur aux réservations refusé

### Dépendances bloquantes
US-007, US-015

### Références
Confluence : 05-data. Écrans : B10, C08.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-022 — Attribuer des droits à récompense idempotents

### Identifiant de reprise
US-022 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-05.

### Contexte et résultat
Les récompenses sont compréhensibles et utilisables une seule fois.

### Exigences
- Grant source unique
- Conditions/version figées
- Dates et éligibilité membre

### Critères d’acceptation
- [ ] Même source rejouée attribue un seul droit
- [ ] Droit expiré n’est pas réservable
- [ ] Un grant de A n’est pas utilisable chez B

### Dépendances bloquantes
US-018, US-021

### Références
Confluence : 04-domain. Écrans : C10.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-023 — Réserver et libérer unités et stock atomiquement

### Identifiant de reprise
US-023 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-05.

### Contexte et résultat
Les récompenses sont compréhensibles et utilisables une seule fois.

### Exigences
- Hold durable et TTL proposé
- Allocations FIFO
- Expiration/annulation sous locks

### Critères d’acceptation
- [ ] Deux réservations avec stock 1 produisent un succès maximum
- [ ] Deux dépenses simultanées ne dépassent pas disponible
- [ ] Annulation et expiration ne libèrent le stock qu’une fois

### Dépendances bloquantes
US-017, US-020, US-021, US-022

### Références
Confluence : 05-data. Écrans : C09.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-024 — Confirmer la remise en magasin

### Identifiant de reprise
US-024 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-05.

### Contexte et résultat
Les récompenses sont compréhensibles et utilisables une seule fois.

### Exigences
- Code réservation et permissions staff/store
- Débit unique
- Audit et état terminal

### Critères d’acceptation
- [ ] Deux confirmations concurrentes honorent une seule fois
- [ ] Magasin non autorisé refusé
- [ ] Expiration en concurrence produit un seul état final cohérent

### Dépendances bloquantes
US-008, US-013, US-023

### Références
Confluence : 02-scope. Écrans : B05, C10.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3506219
