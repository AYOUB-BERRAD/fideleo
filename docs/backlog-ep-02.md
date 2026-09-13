# EP-02 — Tenants, magasins et accès Business

## Objectif
L’enseigne et ses magasins sont administrables avec une isolation démontrée.

**Lot :** L1. **ID stable :** EP-02. **Statut :** prêt à importer, non créé dans Jira.

## US-006 — Créer les tenants et leur onboarding

### Identifiant de reprise
US-006 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-02.

### Contexte et résultat
L’enseigne et ses magasins sont administrables avec une isolation démontrée.

### Exigences
- Créer tenant et statut
- Unicité slug et configuration marque
- Audit création et suspension

### Critères d’acceptation
- [ ] Deux slugs identiques sont refusés sans créer deux tenants
- [ ] Un tenant suspendu ne reçoit plus de nouvelles opérations staff
- [ ] Les autres tenants restent opérationnels

### Dépendances bloquantes
US-002, US-004

### Références
Confluence : 06-security. Écrans : B01, B20.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-007 — Gérer les magasins et leur configuration

### Identifiant de reprise
US-007 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-02.

### Contexte et résultat
L’enseigne et ses magasins sont administrables avec une isolation démontrée.

### Exigences
- Stores tenant-scoped
- Fuseau IANA, horaires, marque et état
- Portée magasins explicite

### Critères d’acceptation
- [ ] Une FK store d’un autre tenant est rejetée
- [ ] Fuseau invalide refusé
- [ ] Cashier ne peut pas changer la configuration

### Dépendances bloquantes
US-006

### Références
Confluence : 05-data. Écrans : B20.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-008 — Authentifier le staff et appliquer rôles et scopes

### Identifiant de reprise
US-008 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-02.

### Contexte et résultat
L’enseigne et ses magasins sont administrables avec une isolation démontrée.

### Exigences
- Intégrer fournisseur OIDC décidé
- Sessions, MFA privilégiés et révocation
- Owner, manager, cashier, marketing, analyst

### Critères d’acceptation
- [ ] Staff A ne peut sélectionner tenant B sans adhésion active
- [ ] Révocation coupe les commandes sensibles
- [ ] Cashier reçoit refus sur ajustement et export nominatif

### Dépendances bloquantes
US-006, US-007

### Références
Confluence : 06-security. Écrans : B01, B21.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-009 — Appliquer RLS et tester les accès croisés

### Identifiant de reprise
US-009 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-02.

### Contexte et résultat
L’enseigne et ses magasins sont administrables avec une isolation démontrée.

### Exigences
- Politiques RLS et FK composites
- Contexte transactionnel sans fuite pool
- Matrice API, jobs et exports

### Critères d’acceptation
- [ ] Une connexion réutilisée de A vers B ne conserve pas A
- [ ] Sans contexte tenant aucune table métier lisible
- [ ] ID valide de B ne permet aucune modification depuis A

### Dépendances bloquantes
US-002, US-006, US-008

### Références
Confluence : 06-security. Écrans : Transverse / technique.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3539012
