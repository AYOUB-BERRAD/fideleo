# EP-12 — AI Copilot et actions validées

## Objectif
Le Copilot aide le commerçant à analyser et rédiger, avec accès borné et validation.

**Lot :** L6. **ID stable :** EP-12. **Statut :** prêt à importer, non créé dans Jira.

## US-049 — Installer les outils IA autorisés et la minimisation

### Identifiant de reprise
US-049 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-12.

### Contexte et résultat
Le Copilot aide le commerçant à analyser et rédiger, avec accès borné et validation.

### Exigences
- Ports fournisseur LLM à décider
- Outils statistiques typés et scope staff
- Quotas et données agrégées

### Critères d’acceptation
- [ ] Demande tenant tiers refusée par outil indépendamment du prompt
- [ ] Aucune requête SQL libre exécutée
- [ ] PII absente des requêtes modèle par défaut

### Dépendances bloquantes
US-009, US-034, US-046, US-047

### Références
Confluence : 06-security. Écrans : Transverse / technique.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-050 — Fournir des réponses Copilot sourcées et datées

### Identifiant de reprise
US-050 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-12.

### Contexte et résultat
Le Copilot aide le commerçant à analyser et rédiger, avec accès borné et validation.

### Exigences
- Conversation Business
- Références aux KPI effectivement consultés
- Gestion inconnus et indisponibilité

### Critères d’acceptation
- [ ] Réponse cite période/filtres des données
- [ ] Absence de données produit réponse insuffisante explicite
- [ ] Injection dans une note CRM ne change pas les permissions

### Dépendances bloquantes
US-049

### Références
Confluence : 09-screens. Écrans : B19.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-051 — Transformer un brouillon IA en action approuvée

### Identifiant de reprise
US-051 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-12.

### Contexte et résultat
Le Copilot aide le commerçant à analyser et rédiger, avec accès borné et validation.

### Exigences
- Draft campagne/segment
- Preview, approbation utilisateur et contrôle de version
- Audit de la décision

### Critères d’acceptation
- [ ] Texte généré seul n’envoie aucune communication
- [ ] Changement de contenu après approbation invalide action
- [ ] Permission retirée avant exécution empêche publication

### Dépendances bloquantes
US-036, US-050

### Références
Confluence : 06-security. Écrans : B19, B14.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3375194
