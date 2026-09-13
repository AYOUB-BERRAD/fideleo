# EP-01 — Fondations, monorepo et delivery

## Objectif
Un socle reproductible et gouverné permet les lots sans divergence technique.

**Lot :** L0. **ID stable :** EP-01. **Statut :** prêt à importer, non créé dans Jira.

## US-001 — Initialiser le workspace TypeScript et verrouiller les versions

### Identifiant de reprise
US-001 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-01.

### Contexte et résultat
Un socle reproductible et gouverné permet les lots sans divergence technique.

### Exigences
- Créer apps et packages de l’architecture
- Choisir versions compatibles documentées et lockfile
- Scripts dev, build, typecheck par workspace

### Critères d’acceptation
- [ ] Un clone propre installe avec frozen-lockfile
- [ ] API et worker compilent ; Next et Expo passent typecheck
- [ ] Aucune dépendance runtime interdite introduite

### Dépendances bloquantes
Aucune dépendance de réalisation ; accès et ADR applicables requis.

### Références
Confluence : 03-architecture. Écrans : Transverse / technique.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-002 — Installer PostgreSQL et Redis locaux avec rôles séparés

### Identifiant de reprise
US-002 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-01.

### Contexte et résultat
Un socle reproductible et gouverné permet les lots sans divergence technique.

### Exigences
- Configuration locale et env.example sans secret réel
- Rôle app séparé du propriétaire et migrations
- Healthchecks et volumes de développement

### Critères d’acceptation
- [ ] Démarrage local documenté reproductible
- [ ] Rôle app ne peut pas désactiver RLS ni tronquer le ledger
- [ ] Aucun port de base de production exposé

### Dépendances bloquantes
US-001

### Références
Confluence : 06-security. Écrans : Transverse / technique.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-003 — Configurer les gates GitHub et la qualité des PR

### Identifiant de reprise
US-003 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-01.

### Contexte et résultat
Un socle reproductible et gouverné permet les lots sans divergence technique.

### Exigences
- CI install, typecheck, tests et build
- PR liée à Jira et ADR
- Interdire imports entre repositories de modules

### Critères d’acceptation
- [ ] Une PR avec erreur de type échoue
- [ ] Un import interdit Domain vers infrastructure est détecté
- [ ] Aucun secret dans logs CI ou artefacts

### Dépendances bloquantes
US-001

### Références
Confluence : 00-governance. Écrans : Transverse / technique.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-004 — Formaliser OpenAPI et les enveloppes d’événements

### Identifiant de reprise
US-004 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-01.

### Contexte et résultat
Un socle reproductible et gouverné permet les lots sans divergence technique.

### Exigences
- Contrats versionnés et client générable
- Schémas événements et codes erreurs
- Vérification des ruptures

### Critères d’acceptation
- [ ] Une rupture non versionnée échoue au contrôle
- [ ] Bigint sérialisé sans perte
- [ ] Un payload événement invalide est rejeté

### Dépendances bloquantes
US-001

### Références
Confluence : 07-api. Écrans : Transverse / technique.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-005 — Construire le design system web et mobile

### Identifiant de reprise
US-005 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-01.

### Contexte et résultat
Un socle reproductible et gouverné permet les lots sans divergence technique.

### Exigences
- Tokens premium et composants adaptés
- Accessibilité et i18n extensible
- États loading, empty, error, forbidden

### Critères d’acceptation
- [ ] Navigation clavier et focus visibles sur web
- [ ] Composants lisibles mobile et en RTL de test
- [ ] États de formulaire ne perdent pas la saisie en erreur

### Dépendances bloquantes
US-001

### Références
Confluence : 09-screens. Écrans : Transverse / technique.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3506193
