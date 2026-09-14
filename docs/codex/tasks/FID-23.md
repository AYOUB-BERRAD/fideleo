# FID-23 — Créer l’identité Customer et ses sessions

Status: In Progress — pull request open for review
Parent: FID-3
Branch: `feature/FID-23-customer-identity-sessions`
Base main: `8ab3dc9cbc3d57600b4e70529335d1bab47e48db`

## Modèle et résolution Customer

- Migration additive `0006_fid_23_customer_identity.sql`; aucune modification de 0001..0005.
- Table globale `customer`: UUID Fideleo, `provider`, `subject`, email vérifié observé,
  lifecycle `ACTIVE|CLOSED` et timestamps. Aucun `tenant_id`, aucune RLS tenant, aucune Membership.
- `(provider, subject)` est l’unique clé externe canonique. L’upsert PostgreSQL atomique conserve le
  même UUID sous retry/race et met à jour l’email vérifié sans recréer le Customer.
- `fideleo_app` peut SELECT/INSERT et mettre à jour uniquement l’email vérifié et ses timestamps;
  aucun DELETE/TRUNCATE ni mutation de l’identité ou du statut.
- Une coordonnée n’est acceptée que depuis un profil WorkOS `emailVerified=true` après
  authentification réussie. L’email reste mutable et non canonique; aucune donnée tenant n’est
  stockée dans le profil global. Aucun modèle téléphone n’est ajouté tant qu’un fait de vérification
  fiable n’est pas disponible.

## Authentification et sessions

- La vérification JWT/session WorkOS est une infrastructure externe neutre, sans type Staff dans le
  domaine. Elle sélectionne explicitement l’audience `staff`, `customer` ou `either`.
- Staff et Customer utilisent des WorkOS Applications/client IDs et API keys serveur distincts.
  L’état actif et la révocation sont interrogés avec l’adapter de l’Application ayant émis le token.
- Les autorisations Staff, memberships, rôles, store scopes et contrôles sensibles PostgreSQL restent
  séparés. Une identité Staff ne bootstrappe jamais un Customer hors route Customer explicite.
- Les routes publiques utilisent `@PublicRoute()` au niveau handler. Le guard global reste
  deny-by-default et les routes métier restent protégées.

## Expo Customer / PKCE et stockage

- Expo AuthSession + navigateur système, Authorization Code, PKCE S256, state et deep link
  `fideleo://auth/callback`; aucun client secret ni API key dans l’application.
- State, verifier et date de départ sont temporairement stockés dans Expo SecureStore
  `WHEN_UNLOCKED_THIS_DEVICE_ONLY`. Le callback doit correspondre, dater de moins de 10 minutes et
  consomme/supprime la transaction avant échange.
- L’échange utilise le client public WorkOS (`client_id` seul) via l’adapter API; un code/verifier
  refusé ou expiré ne résout aucun Customer.
- Access/refresh tokens sont centralisés dans SecureStore, jamais AsyncStorage. Un access token
  expiré déclenche un refresh; tout refresh invalide efface la session. Logout tente la révocation
  puis efface toujours session et transaction locale.
- L’app consomme uniquement les types et routes de `@fideleo/api-client` généré.

## Recovery et endpoints v1

- `POST /auth/customer/exchange` — public explicite, échange code+verifier, `200`, no-store.
- `POST /auth/customer/refresh` — public explicite, rotation de session, `200`, no-store.
- `POST /auth/customer/recovery` — public explicite, délègue à WorkOS, `202 {status: accepted}`
  identique pour email existant/inconnu; aucun lookup local ni token/provider ID exposé.
- `GET /customer/session` — bearer Customer uniquement, revalidation active WorkOS puis résolution
  globale sans tenant.
- `POST /auth/session/revocation` — accepte explicitement une session Staff ou Customer et emploie
  l’adapter correspondant.
- Toutes les routes sont dans l’OpenAPI v1 canonique; le client a été régénéré deux fois de façon
  identique et le checker sémantique passe contre `origin/main`.

## Validation

- Node `24.19.0`, pnpm `10.34.5`, frozen install effectué.
- Régression WorkOS Customer verte: avec `WORKOS_API_KEY=staff-key`, la factory reçoit une seule
  fois `{clientId: customer-client, apiKey: customer-key}`; ce même client porte l’exchange
  confidentiel avec `codeVerifier`, le refresh, `getUser` et recovery. Les deux audiences bearer
  Staff/Customer sont refusées dans le sens croisé.
- Tests ciblés verts: WorkOS Customer 10/10, authentification Staff 9/9, Customer e2e 7/7 et Expo
  18/18. OpenAPI/client généré, secrets, frontières d’architecture, lint, typecheck, format et
  `pnpm build` local (12/12 tâches) sont verts.
- PostgreSQL local reste indisponible (`ECONNREFUSED 127.0.0.1:5432`) et le socket Docker est refusé;
  le `pnpm check` local atteint donc 125 tests verts avant les seuls échecs liés à cette absence
  d’infrastructure. La preuve DB réelle est portée par la CI GitHub.
- CI GitHub Actions verte: https://github.com/mahirattar/fideleo/actions/runs/34890837601 sur le SHA
  de correction `0df8e84`. PostgreSQL 18 et Redis 7 ont exécuté les migrations 0001..0006; le rerun
  et le status finissent tous deux avec `applied=[]` et `pending=[]`.
- `pnpm check` CI: 33 fichiers / 168 tests verts, dont les 5 tests PostgreSQL Customer, les 5 tests
  RLS FID-22, les 17 e2e Staff et les 7 e2e Customer. `pnpm build`: 12/12 tâches. Sondes API
  compilées: live 200, ready 200, création tenant sans bearer 401.
- PR: https://github.com/mahirattar/fideleo/pull/8 — ouverte et non mergée.

## Configuration WorkOS restante

Le dashboard WorkOS n’est pas accessible depuis cet environnement; aucune configuration distante
n’est déclarée faite. Dans le même environnement WorkOS afin de conserver le User/subject global:

1. créer une Application Customer distincte de l’Application Staff;
2. autoriser exactement `fideleo://auth/callback` pour les builds natifs de développement et de
   production (utiliser un development build, pas Expo Go, pour ce schéma);
3. conserver la vérification email AuthKit activée et les emails/reset hébergés WorkOS activés;
4. choisir une politique de session mobile Customer indépendante de la politique Staff/MFA;
5. fournir `WORKOS_CUSTOMER_CLIENT_ID` et `WORKOS_CUSTOMER_API_KEY` au secret store serveur;
6. exposer seulement `EXPO_PUBLIC_WORKOS_CUSTOMER_CLIENT_ID`,
   `EXPO_PUBLIC_WORKOS_AUTHKIT_ISSUER` et `EXPO_PUBLIC_API_URL` au bundle Expo.

Risque restant: le parcours réel navigateur/deep-link, l’envoi recovery et la politique de session
doivent être testés sur builds iOS/Android contre l’Application Customer WorkOS configurée. Les
Memberships commerçant et toute donnée de fidélité restent strictement FID-24 et lots suivants.
