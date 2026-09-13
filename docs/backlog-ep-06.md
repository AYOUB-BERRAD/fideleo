# EP-06 — Parcours premium Client et Business

## Objectif
Les parcours de fidélité complets sont utilisables et accessibles.

**Lot :** L3. **ID stable :** EP-06. **Statut :** prêt à importer, non créé dans Jira.

## US-025 — Intégrer l’accueil client et les fidélités

### Identifiant de reprise
US-025 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-06.

### Contexte et résultat
Les parcours de fidélité complets sont utilisables et accessibles.

### Exigences
- Navigation Expo
- Pages commerces et adhésion
- QR intégré

### Critères d’acceptation
- [ ] Un compte neuf a un état vide utile
- [ ] Changer d’enseigne ne mélange aucun solde
- [ ] Retour réseau recharge les données sans double adhésion

### Dépendances bloquantes
US-005, US-010, US-011, US-013

### Références
Confluence : 09-screens. Écrans : C01, C02, C03, C04, C05.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-026 — Intégrer progression, historique et rewards client

### Identifiant de reprise
US-026 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-06.

### Contexte et résultat
Les parcours de fidélité complets sont utilisables et accessibles.

### Exigences
- Carte de fidélité par enseigne
- Historique paginé et détails
- Réservation et code de remise

### Critères d’acceptation
- [ ] Une compensation montre sa source
- [ ] Solde après remise vient du serveur
- [ ] Échec réseau n’affiche pas de remise réussie fictive

### Dépendances bloquantes
US-005, US-017, US-021, US-023, US-024

### Références
Confluence : 09-screens. Écrans : C06, C07, C08, C09, C10.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-027 — Intégrer le poste d’opérations Business

### Identifiant de reprise
US-027 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-06.

### Contexte et résultat
Les parcours de fidélité complets sont utilisables et accessibles.

### Exigences
- Scan caméra et alternative code
- Gain et remise guidés
- Contexte magasin persistant

### Critères d’acceptation
- [ ] Caméra refusée propose l’alternative sécurisée
- [ ] Double clic n’émet pas deux opérations distinctes
- [ ] Rôle révoqué perd accès sans rechargement manuel nécessaire

### Dépendances bloquantes
US-005, US-008, US-013, US-016, US-024

### Références
Confluence : 09-screens. Écrans : B01, B03, B04, B05.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.

## US-028 — Intégrer profil, consentements et états transverses

### Identifiant de reprise
US-028 — Fideleo V1. Référence préparatoire, pas une clé Jira. Parent EP-06.

### Contexte et résultat
Les parcours de fidélité complets sont utilisables et accessibles.

### Exigences
- Profil et paramètres par tenant
- Accessibilité, i18n et deep links
- États permission/réseau

### Critères d’acceptation
- [ ] Retrait canal visible après reconnexion
- [ ] Deep link vers ressource tierce refusé
- [ ] Navigation clavier web et lecteur d’écran mobile sur parcours critique

### Dépendances bloquantes
US-005, US-012, US-014, US-025

### Références
Confluence : 09-screens. Écrans : C14, C15, B24.
Les règles complémentaires proposées exigent l’ADR accepté avant implémentation. Definition of Done commune : revue, tests pertinents, documentation, autorisations et observabilité. Estimation à raffiner ; aucune affectation automatique.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3571761
