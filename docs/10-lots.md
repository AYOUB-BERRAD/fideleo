# 10 — Lots de réalisation et gates

## Ordre de réalisation
| Lot | Epics | Livrable vérifiable | Prérequis |
|---|---|---|---|
| L0 — Fondations | EP-01 | Monorepo, conventions, CI, contrats, ADR et données test | Accès GitHub et ADR de socle |
| L1 — Identité et enseignes | EP-02, EP-03 | Customer global, tenant/stores, staff, membership, QR | L0 |
| L2 — Fidélité transactionnelle | EP-04, EP-05 | Programmes points/visites, ledger, rewards et remise atomique | L1 |
| L3 — Expériences Client et Business | EP-06 | Parcours intégrés, scan, historique, consentements | L2 ; design amorcé en L0 |
| L4 — Engagement | EP-07 | Tiers, challenges, streaks, récompenses associées | L2 et écrans L3 |
| L5 — Relation client | EP-08, EP-09 | Customer 360, segments, campagnes, automations, avis | L3/L4 selon scénario |
| L6 — POS et intelligence | EP-10, EP-11, EP-12 | POS réel qualifié, analytics, churn, Copilot | Contrat POS amorcé L0 ; L2/L5 |
| L7 — Qualification V1 | EP-13 | Recette complète, sécurité, charge, restore, runbooks et handoff release | Tous les domaines V1 |

La première tranche verticale de démonstration est : Customer rejoint A → QR scanné en magasin A → visite/points → réservation → remise → historique. Le même Customer rejoint B ; aucun point, reward ou détail CRM de A n’est accessible à B. Ce pilote ne remplace pas la V1 complète.
Les dépendances précises entre items figurent dans le backlog ; les lots donnent une séquence macro. Pas de dates ou vélocité inventées. Les estimations restent à raffiner selon résultats de L0 et disponibilité fournisseur.

## Gates
G0 : dépendances compatibles verrouillées, CI green, ADR bloquants tranchés. G1 : tests d’isolation et de révocation passent. G2 : concurrence crédits/redemptions/expiration et reconstruction ledger validées. G3 : parcours accessibles Client/Business, états réseau et langues couverts. G4 : automations sans boucle et consentements respectés. G5 : POS qualifié et chiffres expliqués. G6 : pas de faille critique ouverte, restauration prouvée, pilote accepté par Mahir.
Le contenu fini d’un lot est démontré dans Jira par captures/logs de test expurgés et référence de PR. Un lot à moitié implémenté ne doit pas être masqué par un écran de succès simulé.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3375121
