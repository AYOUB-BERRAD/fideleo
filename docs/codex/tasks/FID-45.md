# FID-45 — Vues d'engagement et simulations

## Périmètre

- Base : `3718370f210779359610885fd0a2980e893f317c` (`main` après merge FID-44).
- Branche : `feature/FID-45-engagement-views-simulations`.
- Jira : FID-45, In Progress, parent FID-7.
- Référence backlog : US-032 — Intégrer les vues d'engagement et simulations.
- ADR-008 acceptée par Mahir le 26 septembre 2026.
- Dépendances livrées : US-005, FID-42, FID-43, FID-44.
- Hors périmètre : FID-76, Missions, Collections, Parrainage, campagnes, automations, déploiement.

## Sources de vérité

Lire avant toute modification :
- `AGENTS.md`, `CODEX_HANDOFF.md`, `docs/12-handoff.md`.
- `docs/02-scope.md`, `docs/04-domain.md`, `docs/07-api.md`, `docs/09-screens.md`.
- `docs/adr-008.md`.
- `docs/codex/tasks/FID-42.md`, `FID-43.md`, `FID-44.md`.
- Les implémentations réelles des API tiers/challenges/streaks, ProgramVersion preview/publication,
  le design system web/mobile et les conventions de navigation Business/Customer.

Jira fait foi pour le besoin ; les API/migrations/tests déjà mergés font foi pour les règles métier.
FID-45 ne doit pas dupliquer les calculateurs FID-42/43/44 côté UI.

## Objectif

Livrer les surfaces C11/C12/C13 et B11/B12 afin que :
- le Customer comprenne son état d'engagement actuel et les conditions à venir ;
- le Business configure et relise des règles de DRAFT, prévisualise/simule leur comportement puis
  publie via le workflow ProgramVersion existant ;
- aucune simulation ou preview ne crée d'effet métier.

## Customer — C11 / C12 / C13

### C11 — Niveaux

Afficher pour la Membership sélectionnée :
- tier courant ;
- unités qualifiantes ;
- période 365 jours ;
- avantages du tier courant ;
- prochain tier et unités restantes ;
- historique borné des assignments ;
- état sans tier explicite ;
- déclassement/historique expliqué sans le présenter comme une perte de points disponible.

Ne jamais recalculer les unités qualifiantes côté mobile. Utiliser la projection serveur FID-42.

### C12 — Challenges

Afficher :
- nom et condition ;
- métrique ;
- cible ;
- progression ;
- période `startsAt/endsAt` ;
- état UPCOMING / ACTIVE / ENDED ;
- complétion ;
- éventuelle disqualification après RETURN/CORRECTION ;
- bonus unités et/ou Reward prévu ;
- droit révoqué si la compensation l'a invalidé avant fulfillment.

Les conditions et dates doivent être visibles avant participation.
Ne jamais afficher un challenge d'un autre tenant ou d'une autre Membership.

### C13 — Streaks

Afficher :
- règle DAILY/WEEKLY ;
- fuseau du programme ;
- période locale courante ;
- succès courant ;
- nombre de succès consécutifs ;
- longest streak ;
- début de série ;
- dernière rupture ;
- historique borné ;
- prochaine échéance en heure locale ;
- revues PENDING >48 h courantes et historiques.

Ne jamais inventer de bouton d'approbation des late reviews : FID-44 les rend visibles mais ne définit
pas de workflow de décision.

### Navigation Customer

Étendre les écrans actuels de façon cohérente avec la Membership sélectionnée.
Les vues Engagement sont contextualisées à une enseigne ; elles ne doivent jamais devenir une vue
globale cross-tenant.

Préserver :
- génération de session et protections contre réponses réseau obsolètes ;
- changement de Customer/Membership ;
- reprise réseau ;
- états loading/empty/error/forbidden ;
- catalogue i18n et direction RTL déjà introduits.

Ne pas casser C06/C07/C08/C09/C10.

## Business — B11 / B12

Créer une surface `/engagement` intégrée au shell Business et à sa navigation.

La page doit fonctionner dans un tenant autorisé et permettre de sélectionner/relire :
- LoyaltyProgram actif ;
- ProgramVersions ;
- DRAFT éditable ;
- PUBLISHED / RETIRED en lecture seule.

### B11 — Tiers

Pour une ProgramVersion :
- lister les définitions ;
- éditer/remplacer celles d'un DRAFT uniquement ;
- seuils, rangs, fenêtre, benefits ;
- afficher clairement les erreurs de validation ;
- version publiée/retirée verrouillée ;
- preview de l'impact avant publication.

### B12 — Challenges & streaks

Challenges :
- nom, métrique, cible, dates, bonus, RewardVersion optionnelle ;
- validation des bornes et de la période ;
- DRAFT uniquement modifiable.

Streaks :
- nom, DAILY/WEEKLY, timezone, targetPeriods, bonusUnits ;
- timezone cohérente avec ProgramVersion ;
- afficher semaine lundi et règle de retard 48 h dans le preview ;
- DRAFT uniquement modifiable.

Les écrans doivent rendre explicites les invariants, pas seulement afficher les payloads JSON.

## Simulation / preview

### Principe

Une simulation est un calcul en lecture seule.
Elle ne peut produire AUCUNE écriture métier.

Après une simulation, les compteurs suivants doivent rester strictement inchangés :
- Activity / ActivityReversal ;
- LedgerEntry / PointLot / allocation / hold ;
- RewardGrant / RewardGrantRevocation ;
- TierAssignment / tier reevaluation state ;
- ChallengeProgress / ChallengeContribution ;
- StreakPeriod / StreakContribution / completion / late review ;
- audit_event ;
- outbox_event ;
- idempotency_record métier ;
- toute autre table transactionnelle.

### Réutilisation obligatoire

- Réutiliser `POST /business/programs/{programId}/versions/{versionId}/preview` pour les règles de
  programme déjà couvertes.
- Pour tiers/challenges/streaks, préférer des fonctions pures du domaine ou un endpoint dry-run
  explicite si le front ne peut pas produire un preview fidèle sans dupliquer les règles.
- Si un endpoint de simulation est ajouté, il doit :
  - exiger l'autorisation Business adaptée ;
  - accepter uniquement une ProgramVersion DRAFT ;
  - être déterministe pour le même input ;
  - ne démarrer aucun worker ni enqueue ;
  - ne prendre aucun chemin d'écriture ;
  - retourner les hypothèses et explications utilisées.

Ne pas simuler en insérant des données puis en rollbackant : la garantie recherchée est l'absence de
chemin d'écriture, pas seulement l'absence de commit final.

### Scénarios minimum à simuler

Tier :
- unités qualifiantes hypothétiques → tier obtenu / prochain seuil.

Challenge :
- Activity count ou earned units hypothétiques ;
- instant métier avant/dans/après la période ;
- résultat progress / completed sans grant réel.

Streak :
- séquence de périodes locales hypothétiques ;
- DAILY/WEEKLY ;
- résultat consécutif / rupture / seuil ;
- aucune création de bonus réel.

La simulation ne doit pas promettre qu'une Activity future sera acceptée : elle explique uniquement
le résultat selon la configuration et les hypothèses fournies.

## Publication

La publication reste exclusivement celle de ProgramVersion :
`POST /business/programs/{programId}/versions/{versionId}/publication`.

Obligations :
- réutiliser `If-Match: "published-N"` ;
- afficher clairement la version publiée observée ;
- un conflit 412 ne doit pas perdre le DRAFT saisi ;
- ne pas créer de second mécanisme de publication tiers/challenge/streak ;
- ne jamais permettre la modification directe d'une version PUBLISHED/RETIRED ;
- relire la version après publication et rendre l'état immutable immédiatement dans l'UI.

## Contrats / API

Réutiliser les endpoints existants :
- tiers Business + Membership + Customer ;
- challenges Business + Membership + Customer ;
- streaks Business + Membership + Customer ;
- Programs versions / preview / publication.

Étendre `GeneratedCustomerApi` pour les lectures Customer engagement au lieu d'appeler le client
généré directement dans les composants.

Si un nouvel endpoint de simulation est réellement nécessaire :
- schéma Zod ;
- OpenAPI ;
- client généré ;
- tests de compatibilité ;
- quantités bigint sous forme de chaînes ;
- aucun champ interne/RLS/clé technique exposé.

Aucune migration n'est attendue par défaut pour FID-45.
Toute migration doit être justifiée par un besoin de persistance explicitement présent dans Jira ;
ne pas créer de table UI/cache/simulation.

## Accessibilité et UX

Business :
- navigation clavier complète ;
- focus visible ;
- formulaires labelisés ;
- erreurs attachées au champ ;
- état loading et action désactivée pendant mutation ;
- retry sans perte de saisie ;
- lecture seule clairement distincte d'un DRAFT ;
- confirmation explicite avant publication.

Customer :
- cibles tactiles conformes au design system ;
- titres/accessibilityRole ;
- états chargement/vide/erreur lisibles ;
- dates lisibles dans la locale ;
- sens RTL respecté ;
- ne pas coder une dépendance visuelle à la couleur seule.

Réutiliser `@fideleo/ui-web`, `@fideleo/ui-native` et les design tokens existants.

## Architecture UI

Éviter un composant géant :
- créer des view-models purs testables pour Tier/Challenge/Streak ;
- séparer chargement réseau, transformation de données et rendu ;
- Business : server page pour lecture initiale lorsque pertinent, composants client/form actions pour
  les mutations ;
- Customer : conserver les gardes de requêtes obsolètes de `CustomerRequestContext`.

Ne pas introduire Redux, Zustand ou une autre bibliothèque d'état uniquement pour FID-45.

## Invariants de sécurité

- Business : chaque appel conserve `x-tenant-id`, audience Staff et permissions serveur.
- Customer : aucun `tenantId` fourni par le client pour contourner la Membership.
- Une UUID connue d'un autre tenant/Customer retourne refus/absence sans fuite.
- La simulation ne doit jamais être un chemin permettant de lire des données d'une autre Membership.
- Ne pas exposer les tables internes de contribution, locks, source_key ou identifiants d'audit.

## Tests de risques minimum

### Customer
- C11 : tier courant / prochain / aucun tier / historique ;
- C12 : upcoming/active/ended/completed/disqualified/reward revoked ;
- C13 : DAILY/WEEKLY, DST déjà projeté par API, rupture, late review PENDING ;
- changement rapide de Membership : ancienne réponse ignorée ;
- Customer A tente Membership de Customer B ;
- offline/error/retry ;
- RTL de test ;
- absence complète de Missions/Collections/Parrainage.

### Business
- navigation vers Engagement ;
- tenant manquant/invalide/refusé ;
- DRAFT éditable, PUBLISHED/RETIRED read-only ;
- validation des tiers/challenges/streaks ;
- conflit de publication If-Match ;
- saisie préservée après erreur réseau/422/412 ;
- simulation répétée deux fois → mêmes résultats ;
- simulation n'écrit dans aucune table métier ;
- simulation concurrente avec Activity réelle sans interaction ;
- permission insuffisante ;
- clavier/focus et erreurs accessibles.

### Régressions
- FID-42/43/44 APIs restent compatibles ;
- client généré reproductible ;
- C06-C10 Customer inchangés ;
- Rewards / Operations / Settings Business inchangés.

## Validation attendue

- `pnpm install --frozen-lockfile` ;
- tests ciblés Customer/Business/API/domain si simulation ajoutée ;
- test DB explicite prouvant zéro écriture de simulation si endpoint backend ajouté ;
- `pnpm generate:api-client` + `pnpm check:api-client` si contrat modifié ;
- compatibilité OpenAPI avec `main` ;
- `pnpm check` ;
- `pnpm build` ;
- CI GitHub verte ;
- review finale centrée sur side effects de simulation, publication concurrente, sécurité et
  accessibilité.

## Contraintes de livraison

- Zero auto-deploy.
- Ne pas merger automatiquement.
- Ne pas toucher FID-76.
- Préserver les fichiers locaux non suivis `5432` / `6379` et tout changement préexistant hors
  FID-45.
- PR liée à FID-45 et ADR-008.
- Après findings : corriger, résoudre, demander re-review du SHA final.
- Après validation finale : merge, commentaire de livraison Jira, passage FID-45 à Done.
