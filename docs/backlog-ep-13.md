# EP-13 — Qualification, exploitation et release V1

## Objectif
La V1 complète peut être exploitée avec preuves de qualité et procédure de reprise.

**Lot :** L7. **ID stable :** EP-13. **Statut :** prêt à importer, non créé dans Jira.

## US-052 — Instrumenter logs, métriques et alertes utiles

### Identifiant de reprise
US-052 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-13.

### Contexte et résultat
La V1 complète peut être exploitée avec preuves de qualité et procédure de reprise.

### Exigences
- Request/correlation IDs
- Retards, erreurs, contention, quotas
- Redaction PII et runbooks

### Critères d’acceptation
- [ ] Crash dispatcher déclenche alerte retard
- [ ] Échec provider identifié sans secret
- [ ] Alerte pointe vers procédure de reprise testable

### Dépendances bloquantes
US-018, US-024, US-039, US-043

### Références
Confluence : 03-architecture. Écrans : Transverse / technique.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-053 — Qualifier sécurité, isolation et concurrence

### Identifiant de reprise
US-053 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-13.

### Contexte et résultat
La V1 complète peut être exploitée avec preuves de qualité et procédure de reprise.

### Exigences
- Tests croisés API/jobs/export/IA
- Concurrence stock, points et expiration
- Tests session/QR/webhooks

### Critères d’acceptation
- [ ] Deux tenants et trois rôles testés en négatif
- [ ] 100 tentatives sur stock 1 : une remise maximum
- [ ] Retrait consentement et envois concurrents respectent la décision

### Dépendances bloquantes
US-009, US-014, US-020, US-024, US-037, US-049

### Références
Confluence : 06-security. Écrans : Transverse / technique.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-054 — Qualifier les parcours complets Client et Business

### Identifiant de reprise
US-054 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-13.

### Contexte et résultat
La V1 complète peut être exploitée avec preuves de qualité et procédure de reprise.

### Exigences
- Recette V1 et accessibilité
- Réseau dégradé et reprise
- Preuves par critère

### Critères d’acceptation
- [ ] P1 à P5 du catalogue passent
- [ ] Aucun bouton sensible n’affiche succès simulé
- [ ] POS réel et canal réel sont distingués de leurs mocks

### Dépendances bloquantes
US-026, US-027, US-028, US-032, US-035, US-040, US-045, US-048, US-051

### Références
Confluence : 09-screens. Écrans : Transverse / technique.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-055 — Tester sauvegarde, restore, performance et rollback

### Identifiant de reprise
US-055 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-13.

### Contexte et résultat
La V1 complète peut être exploitée avec preuves de qualité et procédure de reprise.

### Exigences
- RPO/RTO proposés mesurés
- Charge multi-tenant et contention
- Migration avant/arrière par stratégie documentée

### Critères d’acceptation
- [ ] Restore sur environnement isolé reconstruit ledger/projections
- [ ] Journal effacement réappliqué après restauration
- [ ] Rapport mesure p95 et limites sans inventer SLA tenu

### Dépendances bloquantes
US-020, US-045, US-052, US-053

### Références
Confluence : 03-architecture. Écrans : Transverse / technique.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-056 — Préparer le dossier de release et handoff exploitation

### Identifiant de reprise
US-056 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-13.

### Contexte et résultat
La V1 complète peut être exploitée avec preuves de qualité et procédure de reprise.

### Exigences
- Checklist gates, ADR et configurations
- Runbooks incidents et limites POS
- Revue Mahir et trace acceptation

### Critères d’acceptation
- [ ] Chaque exigence V1 possède item et preuve
- [ ] Aucun secret réel dans le dossier
- [ ] ADR bloquants résolus ou release explicitement bloquée

### Dépendances bloquantes
US-003, US-054, US-055

### Références
Confluence : 12-handoff. Écrans : Transverse / technique.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3539076
