# FID-41 — Profil, consentements et états transverses

## Périmètre

FID-41 raccorde C14, C15 et B24 aux capacités existantes. C15 présente la session Customer,
charge les consentements à l'ouverture d'une enseigne et branche l'export, la fermeture et
l'effacement FID-27. C14 gère uniquement la permission OS locale et un état vide : aucun moteur
Campaign, push token ou provider n'est livré tant qu'ADR-009 reste proposé. B24 expose le contexte
tenant/magasin déjà autorisé par FID-40 sans créer de nouveau réglage métier.

## Décisions et invariants

- `GET /v1/me/consent-policies` expose la policy courante issue du domaine ; le mobile ne code ni sa
  version ni son texte. Aucune migration ou table de préférences n'est ajoutée.
- Consentement EMAIL, permission OS et Membership restent indépendants. Les décisions restent
  append-only et tenant-scoped dans PostgreSQL.
- Les deep links sont parsés par une union fermée. Une Loyalty n'est ouverte qu'après lecture de
  l'endpoint Customer-scoped ; URL externe, ressource étrangère et mutation destructive échouent
  fermées.
- Export, closure et erasure réutilisent FID-27. L'export reste dans l'application authentifiée ;
  aucun bearer n'est placé dans une URL externe. Closure/erasure requièrent une confirmation et ne
  purgent le local qu'après confirmation serveur ou invalidation explicitement classée de la
  session. Une panne réseau de réconciliation conserve les credentials et permet le retry.
- La finalisation destructive est liée à la génération de session Customer, pas à une requête ou à
  un écran. Navigation et changement de Membership ne l'annulent pas ; une nouvelle session ne peut
  jamais être effacée par la fin tardive d'une opération précédente.
- Les nouveaux textes sont dans un catalogue typé avec fallback français, formatage `Intl` et
  direction RTL. Cela ne prétend pas traduire les écrans C01–C10.

## Validation

- `pnpm install --frozen-lockfile` : vert avec Node 24.19.0 et pnpm 10.34.5.
- `pnpm check` : vert sur PostgreSQL 18 vierge migré 0001→0025, 108 fichiers et 694 tests ;
  secrets, frontières d'architecture, OpenAPI, client généré, lint, types et format inclus.
- `pnpm build` : vert, 12 tâches de build réussies, dont les routes Business `/settings` et API.
- Tests FID-41 ciblés : 130 tests Customer/domain/contrats et 17 tests API/PostgreSQL réels,
  tous verts. Ils couvrent notamment le retrait EMAIL persistant après remontage, l'isolation A/B,
  le conflit de policy, le refus d'une Loyalty étrangère, l'export et les actions destructives.
- Tests navigateur Business : 12/12 verts, dont B24 au clavier et retrait automatique d'accès.
- Tests Customer lifecycle/SessionManager ciblés : 67/67 verts. Ils couvrent la classification
  `ACTIVE`/`INACTIVE`/`UNKNOWN`, le refresh hors ligne non destructif, la réponse destructive perdue,
  la navigation concurrente, le remplacement A→B et l'exclusion mutuelle closure/erasure.
- Migration de validation : 0001→0025 appliquées, second passage `applied=[]`, `pending=[]`. FID-41
  n'ajoute ni ne modifie de migration.

## Limites et handoff

Aucun step-up AuthKit explicite n'est disponible dans le socle actuel : les actions destructives
conservent la confirmation forte et les contrôles serveur existants, sans prétendre fournir une
réauthentification. Aucun test VoiceOver/TalkBack ou appareil physique n'est revendiqué. Les
Campaigns, providers push et préférences associées restent hors périmètre et dépendent d'une
décision acceptée.
