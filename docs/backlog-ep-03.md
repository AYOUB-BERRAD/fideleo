# EP-03 — Customer global, memberships et QR

## Objectif
Un client utilise un compte global et consent séparément à chaque fidélité.

**Lot :** L1. **ID stable :** EP-03. **Statut :** prêt à importer, non créé dans Jira.

## US-010 — Créer l’identité Customer et ses sessions

### Identifiant de reprise
US-010 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-03.

### Contexte et résultat
Un client utilise un compte global et consent séparément à chaque fidélité.

### Exigences
- OIDC décidé, vérification coordonnées
- Compte global et récupération
- Sessions mobiles sécurisées

### Critères d’acceptation
- [ ] Deux adhésions commerçant utilisent le même Customer
- [ ] Code ou session expiré refusé
- [ ] Récupération ne révèle pas l’existence d’un compte

### Dépendances bloquantes
US-004, US-006

### Références
Confluence : 04-domain. Écrans : C01, C15.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-011 — Créer et administrer les memberships consenties

### Identifiant de reprise
US-011 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-03.

### Contexte et résultat
Un client utilise un compte global et consent séparément à chaque fidélité.

### Exigences
- Adhésion volontaire
- Unicité tenant/customer et réactivation
- Profil minimum partagé

### Critères d’acceptation
- [ ] Double requête rejoindre crée une seule Membership
- [ ] QR seul ne crée pas d’adhésion
- [ ] Tenant B ne voit pas les memberships de A

### Dépendances bloquantes
US-009, US-010

### Références
Confluence : 04-domain. Écrans : C04, C05, C06.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-012 — Gérer les consentements et préférences par canal

### Identifiant de reprise
US-012 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-03.

### Contexte et résultat
Un client utilise un compte global et consent séparément à chaque fidélité.

### Exigences
- Événements consentement append-only
- Texte/version/source enregistrés
- Marketing distinct de l’adhésion

### Critères d’acceptation
- [ ] Refus marketing n’empêche pas rejoindre
- [ ] Retrait apparaît dans la dernière décision applicable
- [ ] Consentement chez A ne vaut pas consentement chez B

### Dépendances bloquantes
US-011

### Références
Confluence : 02-scope. Écrans : C05, C15, B07.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-013 — Émettre et résoudre le QR sécurisé

### Identifiant de reprise
US-013 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-03.

### Contexte et résultat
Un client utilise un compte global et consent séparément à chaque fidélité.

### Exigences
- Token opaque haché court
- Résolution liée à tenant/store/staff
- Contexte opération sécurisé

### Critères d’acceptation
- [ ] QR expiré/revoqué inutilisable
- [ ] Scan ne crédite aucune unité
- [ ] Personnel ne reçoit ni UUID global ni liste des autres fidélités

### Dépendances bloquantes
US-008, US-011

### Références
Confluence : 06-security. Écrans : C03, B03.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-014 — Gérer export, fermeture et effacement client

### Identifiant de reprise
US-014 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-03.

### Contexte et résultat
Un client utilise un compte global et consent séparément à chaque fidélité.

### Exigences
- Vérification identité
- Exports bornés et purge PII
- Préserver cohérence ledger et journal d’effacement

### Critères d’acceptation
- [ ] Export de soi ne contient aucun autre Customer
- [ ] Lien expiré inaccessible
- [ ] Reprise d’une sauvegarde réapplique le journal d’effacement

### Dépendances bloquantes
US-010, US-011, US-012

### Références
Confluence : 06-security. Écrans : C15, B23.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3539032
