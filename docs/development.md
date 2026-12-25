# Développement local

## Prérequis

- Node.js 24.24.0 (`nvm use` lit `.nvmrc`)
- pnpm 10.34.5
- Docker avec Compose pour PostgreSQL et Redis

Installer et vérifier le socle depuis la racine du monorepo :

```bash
pnpm install --frozen-lockfile
pnpm check
pnpm build
```

`pnpm check` contrôle les frontières, le contrat OpenAPI, ESLint, TypeScript, les tests Vitest et le
format Prettier. `pnpm format` applique uniquement le formatage des sources et configurations.

## Variables d’environnement

Les scripts API, worker et migrations chargent `.env.example`, puis un éventuel `.env` local qui le
surcharge. `.env` n’est jamais versionné. Les valeurs d’exemple sont réservées au Compose local.
L’API et le worker refusent de démarrer si leurs URLs PostgreSQL/Redis sont invalides. Les migrations
utilisent `DATABASE_MIGRATION_URL`, distinct de `DATABASE_URL` du rôle API. Le dispatcher et les
consumers utilisent `DATABASE_WORKER_URL`; ce rôle séparé n'a que les fonctions étroites FID-31 et
FID-33, sans accès brut aux tables de fiabilité, lots, allocations ou holds. Le poller d'expiration
utilise `EXPIRATION_POLL_MS` (50..60000) et `EXPIRATION_BATCH_SIZE` (1..100). Le poller tiers utilise
`TIER_REEVALUATION_POLL_MS` (50..60000) et `TIER_REEVALUATION_BATCH_SIZE` (1..100) ; il consomme une
projection d'échéances sans accès brut tenant-owned. Depuis 0040, le worker prépare le backfill puis
traite les échéances dans deux transactions distinctes ; ne pas les envelopper dans une transaction
commune. Un deadlock PostgreSQL `40P01` annule son lot et produit seulement le log
`TIER_REEVALUATION_CONFLICT` / `retry_pending`, puis une attente `TIER_REEVALUATION_POLL_MS` avant
le passage suivant. Les erreurs non transitoires conservent le comportement `WORKER_FATAL`.
L'upgrade 0040 exige un redémarrage coordonné des workers : l'ancien binaire ne prépare plus le
backfill après cette migration ; voir `docs/codex/tasks/FID-42.md`.

L'API protégée utilise `WORKOS_API_KEY`, `WORKOS_CLIENT_ID` et `WORKOS_AUTHKIT_ISSUER`. Les valeurs de
`.env.example` sont des placeholders non fonctionnels : un environnement AuthKit sandbox doit fournir
ses secrets réels hors Git. Le domaine AuthKit émet les JWT ; l'API vérifie leur signature/issuer/client,
puis relit membership, rôle et scope magasin dans PostgreSQL. Les mutations sensibles vérifient aussi
que la session WorkOS est toujours active.

L'application Business charge `apps/business/.env.local` à partir de
`apps/business/.env.example`. `WORKOS_COOKIE_PASSWORD` scelle la session web côté serveur et
`NEXT_PUBLIC_WORKOS_REDIRECT_URI` doit correspondre exactement à l'URI de callback déclarée dans
AuthKit. Les routes `/sign-in` et `/callback` restent publiques ; `/connexion` aiguille ensuite
vers la console ou l'espace commerçant selon le compte (FID-101) ; les écrans Business exigent une
session AuthKit. Le site public `/fideleo` et ses documents SEO fonctionnent sans configuration WorkOS.

### Site public FID-72

Après `pnpm build`, `pnpm --filter @fideleo/business start` sert la page `/fideleo`.
Elle présente les expériences Client et Business et une démonstration illustrative à trois étapes,
sans formulaire, collecte de contacts, analytics tiers ni QR utilisable. Les capacités non annoncées
disponibles publiquement sont indiquées « En préparation », même si leur socle existe déjà dans Git. Le lien vers l'espace Business conserve
l'authentification existante.

`FIDELEO_PUBLIC_ORIGIN` doit contenir le domaine HTTPS validé **au moment du build**. Next prérend la
page, `robots.txt` et `sitemap.xml` : modifier uniquement l'environnement du serveur ne change pas
ces documents. Sans origine, la page est `noindex, nofollow`, le sitemap est vide et les robots sont
interdits. Avec une origine explicite, seule `/fideleo` figure au sitemap et reçoit une canonique.
HTTP n'est accepté que pour une origine locale de recette, par exemple `http://127.0.0.1:3152`.
Un changement d'origine exige un nouveau build. Le domaine réel et une éventuelle destination de
prise de rendez-vous restent à valider avant publication ; aucun contact fictif n'est intégré.

Les documents publics sont autorisés en GET/HEAD sur une liste de chemins exacte ; POST, y compris
les requêtes de Server Actions, reçoit 405. L’annuaire FID-73 conserve ses exceptions exactes :
GET/HEAD des pages et fiches `/discover`, GET/HEAD de son API de fiche, POST de
`/discover/api/search`. Aucun `Next-Action` ne bénéficie d’une exemption publique.
Tous les autres chemins conservent la politique WorkOS. L’annuaire et les pages Business restent
`noindex, nofollow` ; l’origine configurée autorise uniquement l’indexation de `/fideleo`.
Le provider AuthKit est limité au shell Business, afin que visiter la page publique ne lance aucune
requête de session. Les tests de composant s'exécutent avec
`pnpm --filter @fideleo/business test:browser public-site.spec.tsx` ;
`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` permet d'utiliser un Chromium local si nécessaire.

## PostgreSQL et Redis

```bash
docker compose -f infra/compose.yaml up -d --wait
docker compose -f infra/compose.yaml ps
pnpm --filter @fideleo/database migrate:status
pnpm --filter @fideleo/database migrate
```

Le fichier d’initialisation des rôles ne s’exécute que lors de la création initiale du volume
PostgreSQL. Ne supprimer le volume local que volontairement : cela efface toutes ses données.

## API et sondes

Après `pnpm build`, démarrer l’API :

```bash
pnpm --filter @fideleo/api start
curl --fail http://127.0.0.1:3001/v1/health/live
curl --fail http://127.0.0.1:3001/v1/health/ready
```

La liveness répond si le processus vit. La readiness répond `200` uniquement lorsque PostgreSQL et
Redis répondent; sinon elle répond `503` avec les états `up`/`down`, sans message de connexion ni
secret. Arrêter l’API avec `Ctrl+C`.

Le worker initialise Nest, réclame les deliveries PostgreSQL avec lease, alimente la file BullMQ
`fideleo-domain-events` et traite en parallèle les expirations dues via un claim PostgreSQL
`FOR UPDATE SKIP LOCKED`. Redis n'est jamais la source de vérité de l'expiration. Il reste actif
jusqu'à `SIGINT`/`SIGTERM` :

```bash
pnpm --filter @fideleo/worker start
```

Les jobs contiennent seulement `eventId` et `consumerName`. Les futurs consumers enregistrés doivent
appeler `consumeEventOnce`; aucun consumer métier Activity/FID-29 n'est créé par FID-31.

## Arrêt de l’infrastructure

```bash
docker compose -f infra/compose.yaml down
```

Cette commande conserve les volumes locaux.
