# FID-39 — Progression, historique et rewards client

## Périmètre livré

FID-39 ajoute C06 « Ma fidélité » et C07 « Historique » à la navigation Customer de FID-38. C08 à
C10 sont réutilisés sans changer Reward, Grant ou Redemption. ADR-008 restant proposé, aucun tier,
challenge, streak ou bonus d'engagement n'est implémenté.

## API, données et invariants

- `GET /v1/me/memberships/{membershipId}/loyalty` retourne la position canonique
  `balance/available/debt/activeHolds` et une page du ledger, bigint en chaînes décimales.
- La Membership est relue sous le Customer courant ; tenant, programme et compte sont dérivés côté
  serveur. Une Membership étrangère est indistinguable d'une ressource absente.
- `0024_fid_39_customer_loyalty_history.sql` ajoute deux fonctions étroites `SECURITY DEFINER`, un
  index `(tenant_id, account_id, occurred_at DESC, id DESC)`, aucun historique parallèle, et accorde
  l'exécution uniquement à `fideleo_app`.
- La position invoque le règlement FIFO FID-33. Le ledger reste l'unique vérité comptable.
- Le curseur décroissant est `(occurred_at, ledger_entry.id)`. La provenance est jointe aux relations
  Activity, ActivityReversal et Redemption ; les expirations sont distinguées sans exposer la clé
  source brute ou une donnée Staff.

## Interface et reprise

C06 affiche programme/unité, solde, disponible, dette et holds sans conversion `number`. C07 est une
liste paginée et dédupliquée. Les générations de `CustomerRequestContext` rejettent les réponses
d'une ancienne Membership. C09 relit aussi la position Loyalty : après fulfillment, aucun calcul
`ancienSolde - coût` ne fait foi. Une réponse réseau perdue conserve l'intention durable et reste
incertaine sans afficher de succès fictif. La fraîcheur de la position est rattachée au Customer et
à la Membership : après une mutation Redemption, un échec de relecture masque les anciens chiffres
jusqu'à une nouvelle réponse Loyalty acceptée dans ce même contexte.

## Validation

- Contrats et présentation : bigint, provenance fermée, pagination, déduplication et libellés.
- Composant monté : C06 dette/position, C07 compensation/pagination, relecture serveur après
  fulfillment, fraîcheur après fulfillment/réservation et isolation A/B, plus non-régressions
  C08-C10/session/intention.
- API/PostgreSQL réel : Activity +10, RETURN -3 relié, crédit bigint, hold actif, position canonique,
  pagination et isolation Customer A/B.
- Migration : base temporaire de `0001→0023`, upgrade `0023→0024`, second passage `applied=[]`,
  statut `pending=[]`, privilèges minimaux et conservation des données.
- `pnpm install --frozen-lockfile` : réussi avec pnpm 10.34.5.
- `pnpm check` : réussi sur une base PostgreSQL temporaire neuve, 101 fichiers / 632 tests ; secret
  scan, frontières, OpenAPI, lint, typecheck et format sont verts.
- `pnpm build` : réussi, 12 tâches sur 12.
- Migration : `0001→0024` applique 24 migrations, second passage `applied=[]`, statut `pending=[]` ;
  upgrade isolé `0023→0024` vert et base temporaire supprimée après validation.
- Client généré deux fois : SHA-256 stable
  `bfae4b80fecb3ca2cb4eaf750cc8308fa2eb691e3b1b94b7047345e0a6589eea`.

## Limites et handoff

Aucun test appareil/simulateur n'est revendiqué. Les tests montent l'écran React Native et valident
séparément l'API avec PostgreSQL réel. Les tiers/challenges/streaks attendent une décision acceptée ;
FID-40 et les tickets suivants restent hors périmètre.
