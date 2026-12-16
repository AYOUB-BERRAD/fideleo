# 02 — Scope V1 et règles produit

## V1 vendable complète
Les lots livrent progressivement un seul périmètre V1. Un environnement pilote peut servir à la recette ; il ne retire aucune des fonctionnalités ci-dessous de la cible vendable.

| Domaine | Inclus V1 | Limite explicite |
|---|---|---|
| Identité | Compte Customer global, coordonnées vérifiées, sessions et préférences | Pas d’historique global exposé au commerçant |
| Fidélités | Adhésion volontaire par tenant, QR client, points ou visites | Ni transfert inter-tenant ni valeur monétaire |
| Rewards | Catalogue, conditions, coût en unités, stock, attribution, réservation et remise | Pas d’achat ni d’encaissement |
| Tiers | Niveaux, seuils, avantages, progression et historique | Une règle versionnée par programme |
| Challenges | Objectifs datés sur activités validées, progression, attribution unique | Aucune Mission sociale ou collection |
| Streaks | Séries de périodes consécutives, fuseau du programme, interruption visible | Pas de séries partagées entre commerçants |
| Campagnes | Segments, contenu, planification, prévisualisation, consentement, reporting | Canaux réellement intégrés seulement |
| Automations | Déclencheur, filtres typés, action autorisée, délai, pause, retries, historique | Aucun script arbitraire utilisateur |
| Avis Google | Lien par magasin, demande neutre, suivi des invitations et clics | Pas de récompense contre avis ; clic ≠ avis publié |
| Customer 360 | Historique tenant, soldes, niveaux, interactions, consentements et risque | Pas de recherche globale des clients Fideleo |
| Churn | Score de risque explicable, date de calcul, motifs, données insuffisantes | Modèle heuristique proposé, pas une probabilité calibrée |
| AI Copilot | Analyse des KPI disponibles, idées et brouillons de campagnes | Publication après validation explicite du Business |
| Analytics | Cohortes, fidélité, campagnes et comparaison de magasins autorisés | PostgreSQL et agrégats initiaux |
| Multi-store | Rôles par tenant/magasin, horaires et configuration | Une enseigne tenant ; franchisés indépendants = tenants distincts |
| POS | Contrat d’adaptateur, réception sécurisée, mapping, déduplication, annulations | Premier fournisseur réel à sélectionner ; aucune compatibilité universelle annoncée |

## Règles proposées pour une implémentation déterministe
RG-01 : une seule Membership par couple (tenant, customer), réactivable ; état active, suspended ou closed. Adhérer nécessite une action explicite du client ; le QR seul n’inscrit pas automatiquement chez un commerçant.
RG-02 : un programme publié actif par tenant pour V1 ; plusieurs versions historiques. Mode POINTS ou VISITS. Pas de mélange des unités dans un compte. Un changement de mode exige une nouvelle version et une stratégie de migration explicitée par ADR.
RG-03 : points et visites sont des entiers sans valeur financière. Les montants observés d’une vente POS peuvent servir au calcul des points via règles d’arrondi versionnées ; aucun statut de paiement n’est géré dans Fideleo. Cette règle vise les ventes des clients des commerçants : l’abonnement d’un commerçant à Fideleo est suivi à la main par le superadmin (règlements reçus hors Fideleo, sans encaissement ni donnée bancaire), selon l’ADR-017 une fois accepté.
RG-04 : chaque opération garde activité source, règle/version, magasin, horodatage effectif et de réception, acteur et clé de déduplication. L’événement et le ledger sont validés dans une transaction.
RG-05 : solde disponible = max(0, solde du ledger − réservations actives). Un débit de redemption ne peut rendre le solde négatif. Une annulation POS peut créer une dette de points si les points ont déjà été consommés ; aucun nouveau débit utilisateur tant que la dette n’est pas compensée par des gains.
RG-06 : aucune édition/suppression de ligne du ledger. Corrections et retours ajoutent une écriture liée à la source avec motif. Les compensations cumulées ne dépassent pas la quantité d’origine. Les ajustements manuels nécessitent une permission manager et un motif.
RG-07 : une récompense peut être débloquée par coût, palier ou challenge. L’attribution fixe les conditions/version. La réservation gèle unités et stock pendant 10 minutes proposées ; la confirmation en magasin consomme les unités une fois. Expiration et confirmation concurrentes sont sérialisées. Une récompense honnorée n’est pas annulée implicitement par un webhook tardif : créer un cas de rapprochement.
RG-08 : les unités expirables sont allouées par lots de gains FIFO selon expires_at puis created_at/id. L’expiration ne porte que sur la quantité restante non consommée/non réservée ; une réservation maintient le droit jusqu’à sa fin, puis expiration immédiate si nécessaire. Paramètre d’expiration désactivé par défaut tant qu’aucune règle publiée ne le définit.
RG-09 : un événement source compte au plus une fois pour chaque progression. Un gain bonus est balisé et ne redéclenche pas lui-même challenge/streak. Les retours compensent les métriques et réévaluent les droits non consommés.
RG-10 : les tiers suivent les unités qualifiantes nettes sur une fenêtre glissante de 365 jours proposée ; réévaluation quotidienne et après annulation. Les unités consommées en reward ne réduisent pas les unités qualifiantes. Les seuils, avantages et fenêtres sont versionnés et visibles.
RG-11 : un streak compte au plus un succès par période locale ; la période est quotidienne ou hebdomadaire (lundi), définie avec le fuseau IANA du programme. Tolérance de retard proposée : 48 heures ; passé ce délai, revue explicite. Heure d’été et arrivée désordonnée couvertes en recette.
RG-12 : communications marketing après consentement valide par tenant et canal, vérifié à l’envoi. Cap proposé : 1 communication marketing/jour et 3/7 jours par membre et tenant, toutes campagnes/automations confondues ; plage silencieuse 21h–9h locale. Messages de sécurité séparés.
RG-13 : demandes d’avis neutres et ouvertes sans sélection des seuls clients satisfaits. Pas de points ni récompenses liés au dépôt, à la note ou au retrait d’un avis. La politique Google interdit les avis incités et la sollicitation sélective positive : [politique officielle](https://support.google.com/contributionpolicy/answer/7400114?hl=en).

RG-01 à RG-13 complètent les décisions utilisateur ; elles restent proposées via ADR-006 à ADR-010, à valider avant implémentation métier. Aucun seuil commercial arbitraire n’est présenté comme acquis.

## Gates V1
Tous les parcours Client/Business retenus passent en recette, l’isolation croisée est démontrée, les redemptions et retries sont atomiques, la restauration est testée, les consentements sont appliqués, et un POS réel est qualifié sur accès fournisseur. Sans fournisseur connecté, la démonstration utilise un simulateur explicitement identifié et le gate POS V1 reste ouvert.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3407873
