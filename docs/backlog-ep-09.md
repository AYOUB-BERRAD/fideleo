# EP-09 — Campagnes, automations et avis Google

## Objectif
Les communications sont utiles, consenties, contrôlées et mesurables.

**Lot :** L5. **ID stable :** EP-09. **Statut :** prêt à importer, non créé dans Jira.

## US-036 — Composer, approuver et planifier les campagnes

### Identifiant de reprise
US-036 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-09.

### Contexte et résultat
Les communications sont utiles, consenties, contrôlées et mesurables.

### Exigences
- Contenu/version et audience figée
- Preview sans envoi
- Approbation et programmation

### Critères d’acceptation
- [ ] Modifier contenu annule l’approbation précédente
- [ ] Campagne non approuvée ne démarre pas
- [ ] Audience figée ne contourne pas retrait consentement

### Dépendances bloquantes
US-005, US-012, US-034

### Références
Confluence : 02-scope. Écrans : B14.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-037 — Livrer les communications avec quotas et consentements

### Identifiant de reprise
US-037 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-09.

### Contexte et résultat
Les communications sont utiles, consenties, contrôlées et mesurables.

### Exigences
- Adaptateur canal décidé
- Caps transverses et heures silencieuses
- Delivery durable et callbacks

### Critères d’acceptation
- [ ] Retrait après scheduling bloque envoi
- [ ] Deux campagnes concurrentes respectent le cap
- [ ] Timeout ambigu est rapproché sans renvoi aveugle

### Dépendances bloquantes
US-018, US-028, US-036

### Références
Confluence : 06-security. Écrans : C14, B15.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-038 — Configurer des automations bornées et simulables

### Identifiant de reprise
US-038 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-09.

### Contexte et résultat
Les communications sont utiles, consenties, contrôlées et mesurables.

### Exigences
- Trigger/filter/delay/action typés
- Version, pause et simulation
- Protection boucles et profondeur

### Critères d’acceptation
- [ ] Simulation ne produit aucun effet externe
- [ ] Activation d’un cycle interdite
- [ ] Même événement ne lance pas deux runs de même version/membre

### Dépendances bloquantes
US-018, US-030, US-031, US-034, US-037

### Références
Confluence : 03-architecture. Écrans : B16.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-039 — Exécuter et superviser les runs d’automation

### Identifiant de reprise
US-039 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-09.

### Contexte et résultat
Les communications sont utiles, consenties, contrôlées et mesurables.

### Exigences
- Step runs durables et échéances
- Retry idempotent
- Pause/annulation et reprise

### Critères d’acceptation
- [ ] Restart worker reprend étapes échues une fois
- [ ] Pause empêche nouvelles étapes à effets
- [ ] Les erreurs exposent code/action sans secret

### Dépendances bloquantes
US-038

### Références
Confluence : 03-architecture. Écrans : B16.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-040 — Configurer les demandes neutres d’avis Google

### Identifiant de reprise
US-040 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-09.

### Contexte et résultat
Les communications sont utiles, consenties, contrôlées et mesurables.

### Exigences
- Lien Google par magasin
- Invitation neutre
- Statistiques invitations et clics

### Critères d’acceptation
- [ ] Aucun critère satisfaction ne filtre les destinataires
- [ ] Aucun point ou reward contre note/avis
- [ ] Clic affiche clic, pas avis publié

### Dépendances bloquantes
US-007, US-012, US-016, US-037

### Références
Confluence : 02-scope. Écrans : C16, B17.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-041 — Mesurer et afficher les résultats de campagne

### Identifiant de reprise
US-041 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-09.

### Contexte et résultat
Les communications sont utiles, consenties, contrôlées et mesurables.

### Exigences
- Statuts fournisseur documentés
- Déduplication callbacks
- Filtres campagne/store

### Critères d’acceptation
- [ ] Callback dupliqué ne gonfle pas les compteurs
- [ ] Délivré absent si fournisseur ne le confirme pas
- [ ] Attribution observée distinguée de causalité

### Dépendances bloquantes
US-018, US-036, US-037, US-040

### Références
Confluence : 09-screens. Écrans : B15.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3244158
