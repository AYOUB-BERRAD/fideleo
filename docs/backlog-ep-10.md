# EP-10 — Intégrations POS et rapprochement

## Objectif
Les événements d’un premier POS réel alimentent la fidélité sans paiement Fideleo.

**Lot :** L6. **ID stable :** EP-10. **Statut :** prêt à importer, non créé dans Jira.

## US-042 — Définir le port POS et le simulateur contractuel

### Identifiant de reprise
US-042 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-10.

### Contexte et résultat
Les événements d’un premier POS réel alimentent la fidélité sans paiement Fideleo.

### Exigences
- SaleObserved, VisitObserved, SaleReversed
- Payload typé et références
- Simulateur identifié comme tel

### Critères d’acceptation
- [ ] Contrat ne contient pas d’opération d’encaissement
- [ ] Jeux vente/retour/duplicata couvrent le port
- [ ] Aucun nom fournisseur réel annoncé supporté par simulateur

### Dépendances bloquantes
US-004, US-015

### Références
Confluence : 07-api. Écrans : Transverse / technique.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-043 — Recevoir les webhooks POS signés et dédupliqués

### Identifiant de reprise
US-043 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-10.

### Contexte et résultat
Les événements d’un premier POS réel alimentent la fidélité sans paiement Fideleo.

### Exigences
- Signature bytes bruts, timestamp, secret rotation
- Inbox durable et status
- Protection quotas/taille

### Critères d’acceptation
- [ ] Signature invalide n’enregistre aucune activité
- [ ] 202 seulement après inbox durable
- [ ] Même event ID et hash différent part en quarantaine

### Dépendances bloquantes
US-009, US-018, US-042

### Références
Confluence : 06-security. Écrans : Transverse / technique.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-044 — Mapper magasins et membres puis traiter les retours

### Identifiant de reprise
US-044 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-10.

### Contexte et résultat
Les événements d’un premier POS réel alimentent la fidélité sans paiement Fideleo.

### Exigences
- Mapping externe sous contrôle
- Liaison membre validée
- Retours orphelins et désordonnés

### Critères d’acceptation
- [ ] Store externe non mappé mis en attente explicite
- [ ] Email seul ne lie pas un membre sans validation
- [ ] Retour avant vente est rapproché sans crédit net indu

### Dépendances bloquantes
US-007, US-011, US-019, US-043

### Références
Confluence : 05-data. Écrans : B22.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-045 — Qualifier le premier adaptateur POS réel

### Identifiant de reprise
US-045 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-10.

### Contexte et résultat
Les événements d’un premier POS réel alimentent la fidélité sans paiement Fideleo.

### Exigences
- Fournisseur et sandbox validés par ADR
- Adapter, contrat, diagnostics et runbook
- Jeu réel anonymisé et limites

### Critères d’acceptation
- [ ] Vente et retour partiel sandbox rapprochent le ledger
- [ ] Rejeu batch fournisseur ne double rien
- [ ] Support annoncé limité aux scénarios testés sur ce fournisseur

### Dépendances bloquantes
US-042, US-043, US-044

### Références
Confluence : 02-scope. Écrans : B22.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3375170
