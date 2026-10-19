# FID-50 — B1 / Resend (développement uniquement, OFF par défaut)

> **Date : 2026-10-19** · [Jira FID-50](https://qliktable.atlassian.net/browse/FID-50) : **In Progress**.
>
> **Décision utilisateur :** « OK GO » pour **Resend comme cible de développement technique B1**, pas comme fournisseur activé ni validation globale d'ADR-009.
>
> **Base Git figée pour le démarrage :** `main = eb03493b5412e0e0d599523ff309e745bbbf3d35` (PR #47 B0 mergée, CI post-merge verte). Branche préparée : `feature/FID-50-resend-b1-adapter`.
>
> **Autorisations :** développement et tests **offline** d'un adaptateur Resend, migrations additives et tests de contrat avec fake HTTP local, commit/push/PR **sans merge**. **Interdictions :** aucun compte Resend, credential réel, abonnement/facturation, DNS, domaine, SMTP/API externe, email même de test, webhook public, déploiement, activation runtime, changement Jira ou adoption ADR.

## 1. Reprise et sources de vérité — sans relecture inutile

1. Lire `AGENTS.md`, `CODEX_HANDOFF.md`, `docs/codex/tasks/FID-50.md`, le présent handoff, `docs/decisions/FID-50-email-provider-evaluation.md`, `docs/adr-009.md` (**PROPOSÉ**) ; consulter Jira FID-50 au besoin.
2. Vérifier `git status --porcelain`, `git branch --show-current`, `git worktree list`, `git fetch origin`, `origin/main` et `origin/feature/FID-50-resend-b1-adapter`. **Préserver tous les changements/worktrees existants** ; employer un worktree neuf si le répertoire principal n'est pas propre. Ne jamais `reset --hard`, `clean -fd`, stash destructif ni force-push. Ne modifier ni `main`, ni le worktree Gemini, ni FID-76.
3. Lire **seulement** les modules ciblés : `packages/domain/src/communications/email-delivery.ts`, `packages/database/src/communications-delivery.ts`, `packages/database/migrations/0047_*.sql` et `0048_*.sql`, `apps/worker/src/communications-delivery-poller.ts`, `apps/worker/src/main.ts`, `packages/config/src/index.ts`, et tests FID-50. Les anciens fichiers de migration `0001`–`0048` restent **immuables**.

## 2. Décision technique et garde-fous non négociables

- **Resend sélectionné uniquement comme cible d'adaptateur B1**, sur l'API `POST /emails` pour pouvoir décider **par Membership** dans Fideleo. Il ne s'agit pas d'activer le produit marketing ni de valider les conditions commerciales/juridiques. **Vérifier à nouveau la politique de Resend** sur newsletters via `/emails` avant une activation ultérieure ; les pages publiques peuvent distinguer `/emails` transactionnel et `/broadcasts` marketing. L'incertitude n'interdit pas d'écrire un adaptateur offline.
- **Aucun chemin réseau Resend exécutable dans le worker principal.** Conserver `new DisabledEmailDeliveryProvider()` dans `apps/worker/src/main.ts` et `delivery=NOT_CONFIGURED`. Ne pas créer de flag qui suffise à activer l'envoi en production. Ne pas introduire de secret en `.env.example` permettant l'activation live. Si un client Resend existe, son transport doit être **injecté uniquement dans les tests** avec fake `fetch`/serveur HTTP `127.0.0.1` et sans DNS sortant.
- Phase A fait une admission transactionnelle et revalide statut/consentement/quotas/heures. Elle ne fait pas un **commit atomique avec la sortie HTTP**. Ne pas promettre d'“exactly once” au-delà des garanties documentées du provider ; l'effet externe commence après le dernier contrôle maîtrisable par Fideleo. Le retrait pendant un transport déjà accepté reste un cas in-flight.
- **Resend idempotencyKey** : clé stable, payload identique, TTL fournisseur **24 h**, conflit `409 invalid_idempotent_request` non retentable, `409 concurrent_idempotent_requests` temporaire mais ne justifiant jamais un second send aveugle après un timeout ambigu. Si ACK perdu et absence de lookup read-only par clé, rester `UNKNOWN`, superviser et réconcilier manuellement plutôt que renvoyer après expiration du TTL.
- La clé SQL actuelle `provider_key = email:<tenant_uuid>:<campaign_uuid>:<version>:<membership_uuid>` est **interne et corrélable**. Il est interdit de la transmettre comme header, tag, URL, tracking ou métrique Resend. Utiliser **un UUIDv4 externe aléatoire**, stable **persisté avant le premier effet**, avec mapping tenant/provider/account/attempt, unicité sous concurrence, FK tenant composites, `ENABLE/FORCE RLS`, privilèges worker minimaux et `SECURITY DEFINER` contrôlé. Nouvelle migration `0049` ou numéro suivant libre ; ne jamais réécrire `0047` ou `0048`.
- **PII** : email du client, nom, corps du message et URL de désabonnement restent éphémères dans la mémoire du composant de composition ; **aucune persistance en clair ni log** des adresses, messages, credentials ou IDs global customer. Résoudre l'email vérifié et le contenu approuvé seulement **après** l'admission, puis traiter proprement `DENIED/UNSET`, CLOSED/erased et changements de scope. Prévenir les fuites vers le frontend.
- Consentement, Customer/Membership active, staff rights, approval/version, quota cross-campagnes et IANA quiet hours doivent rester la source de vérité Fideleo. Les headers email marketing doivent inclure `List-Unsubscribe`, `List-Unsubscribe-Post` et un lien de désabonnement visible lorsque l'usage marketing sera autorisé ; en B1 utiliser seulement des valeurs de tests synthétiques.
- **Webhooks** : concevoir un vérificateur **sans route publique** à partir du raw body, `svix-id`, `svix-timestamp` et `svix-signature` avec secret **de test injecté** ; délai de replay borné, vérification avant parsing, corrélation via la référence/UUID externe persistée, dédup et transitions monotones ; ne pas exposer l'inbox, le webhook ou les clés réelles tant que l'activation n'est pas autorisée. Un event `contact.updated` n'est pas une preuve d'opt-out tenant sans mapping.
- `lookup(providerKey)` sans ID Resend connu **ne peut pas inventer `NOT_FOUND`**. Si un ACK fournit l'email ID, un GET by ID pourra être simulé et testé (sans réseau réel), sinon `UNKNOWN`. `BOUNCED`, `COMPLAINED`, `DELIVERED` sont des observations distinctes ; choisir explicitement un mapping métier sûr, sans état rétrograde.
- **ADR-009 global** : toujours **PROPOSÉ**. Les valeurs `1/jour`, `3/7 jours`, `21:00–09:00` restent candidates tant que non approuvées. Aucune modification implicite de policy default, d'auth ni de capacité publique.

## 3. Livraison attendue — quatre checkpoints logiques

**C1 — Contrat et schéma additifs.** Mapper le `EmailDeliveryProvider` existant au besoin sans casser son simulateur, durable outbound UUIDv4 + règles d'unicité, RLS/privileges et tests PostgreSQL réels (fresh, upgrade, rerun, checksums). Tester deux workers et tenants distincts. Pas de crédentials/dépendance cloud.

**C2 — Adaptateur offline.** Implémenter un adaptateur Resend derrière un **transport injecté fake**, sans sélection runtime, avec payload déterministe de test, headers de désabonnement, validation des champs/limites, UUID externe, signature de réponse/erreur correcte selon contrat. Cas : ACK, `409` concurrents et payload mismatch, `429`, `400/401/403`, timeout avant/après ACK, `5xx`, réseau perdu ; ne jamais journaliser la requête avec PII. Résultat ambigu = `UNKNOWN`; pas d'auto-send sur statut inconnu.

**C3 — Réconciliation et callbacks locaux.** Vérification de la signature Svix sur **raw body** et fenêtre temporelle (test avec clé synthétique), dédup event ID, spoof cross-tenant rejeté, événements désordonnés, désabonnement/bounce/complaint vers suppression locale appropriée. Aucun endpoint public, aucune migration destructive ; ne pas exploiter une preuve de `NOT_FOUND` inexistante.

**C4 — Tests et PR.** `pnpm install --frozen-lockfile`, `pnpm check`, `pnpm build` séquentiels et tests d'intégration ciblés ; Playwright seulement si les écrans changent (sinon vérifier la CI). Vérifier tests de sécurité/régression POS/outbox/campaign preparation/FID-49, logs sans PII et absence totale de réseau extérieur. Commit/push et PR ouverte non-draft (`Jira: FID-50`, `ADR: ADR-009`), sans merge/deploy/Jira.

**Périmètre strict :** une tranche technique locale testable. Si des exigences ne peuvent être satisfaites proprement sans choisir le domaine d'envoi, le fournisseur de DNS, la politique de conservation, une clé live ou un endpoint public, **implémenter seulement leur port/contrat/test fake** et indiquer le blocage au lieu d'inventer une décision.

## 4. AGY réellement en action, optimisé crédits

**Modèle cible : `gemini-4-argon-high` si retourné par `agy models` ; sinon `gemini-3.8-flash-high` si présent. Ne jamais forcer un modèle absent.** Codex High développe et effectue ses tests ciblés avant toute revue.

- Pour **C1/C2**, faire d'abord une revue interne Codex du diff et des tests ; ne pas appeler Gemini après chaque fichier ni lancer `agy` sur le repo entier. Réserver **une revue AGY finale** après le premier SHA poussé et la CI, éventuellement un seul checkpoint supplémentaire si un risque P1/P2 concurrence/idempotence est identifié ; **maximum trois cycles au total**, et une seule invocation par SHA/base/modèle grâce au cache local.
- **Procédure AGY fiable validée sur B0 :** préassembler sous Codex un prompt autonome (diff `merge-base..SHA`, fichiers complets strictement nécessaires, tests de risques, ADR), **puis** appeler depuis un dossier temporaire vide l'agent natif **sans outils** `fideleo-static-review` via `agy --agent fideleo-static-review --model gemini-4-argon-high --mode plan --sandbox --output-format json --print-timeout 8m -p "$PROMPT"` (adapter seulement le modèle si listé). **Ne pas demander à AGY d'exécuter Git, RunCommand, de lire un chemin local ou le worktree.** Ne pas désactiver le sandbox ni autoriser `command(*)`.
- Prévoir un plafond raisonnable de prompt : **diff ciblé + extraits d'architecture pertinents** ; éviter de recopier le dossier B0 entier et de charger `backlog.json`. Prioriser les invariants de sécurité et les changements de code. Si gros diff, scinder **en deux revues indépendantes maximum**, l'une DB/security et l'autre adapter/webhook, documenter le périmètre de chaque revue ; ne pas qualifier un sous-ensemble de couverture totale.
- Lire JSON brut : code retour, `status=SUCCESS`, `response` non vide / `structured_output` valide, `tool_calls=0`, `denied_actions=[]`, findings P1/P2/P3, SHA audité, modèle exact, tokens entrée/sortie/total. Sinon **INCONCLUSIVE**, pas PASS et pas de relance automatique si la limite atteinte. Vérifier chaque finding dans le code avec reproduction ; corriger les P1/P2 confirmés, tests, nouveau SHA, CI et nouvelle review seulement si requis.
- Rapports horodatés par SHA dans `~/.local/state/fideleo/agy-review/`, cache par `base/head/model/review-scope` ; ne pas publier les PII, secrets ni dumps complets en PR. Fournir SHA du JSON brut si possible et compte de tokens.
- **Ne pas prétendre avoir utilisé AGY** sans exécution vérifiée : son appel sur le ThinkPad doit être effectué par Codex local, pas par cette conversation ChatGPT.

## 5. Gates de sortie et suite

- Tests et CI GitHub verts sur SHA exact, review AGY exploitable, P1/P2 bloquants à zéro, revues GitHub résolues ; aucune sortie réseau ni route publique activée.
- Pas de merge ni de modification Jira par Codex : **ChatGPT** relira PR/CI/risques et décidera du merge selon notre workflow.
- **Même après merge B1 offline :** FID-50 reste `In Progress` tant que les conditions de lancement réel ne sont pas validées. ADR-009 global reste proposé, pas d'abonnement, de domaine ou d'envoi automatique.
- Décisions ultérieures nécessaires avant **activation live** : fournisseur confirmé pour newsletters, coûts/quotas, politique d'opt-out/rétention, identité expéditeur et DNS, environnement de test et secrets, webhook public sécurisé, validation privacy/légale, budget et autorisation d'envoi.
- Ne pas démarrer FID-51, FID-76 ou d'autres modules sans mandat.

**Ligne de clôture du rapport Codex :** `FIDELEO_B1_RESEND_AGY_READY` si code/test/CI/revue AGY validés ; sinon `FIDELEO_B1_RESEND_AGY_INCONCLUSIVE`. Mentionner SHA, PR URL, tests, CI, modèle réel, tokens et findings.

## 6. État d'exécution B1 — 2026-10-19

- C1 : migration additive `0049` avec UUIDv4 fournisseur persistant, empreinte de payload, référence Resend, fencing de lease, RLS forcée, privilèges worker minimaux et suppression locale bounce/complaint. Les migrations `0001`–`0048` restent inchangées.
- C2 : adaptateur Resend purement offline derrière trois ports injectés (identité, composition et transport), sans client réseau concret. Les payloads synthétiques couvrent les headers de désabonnement, l'idempotence stable, les ACK, conflits `409`, limites `429`, rejets `400/401/403`, erreurs `5xx`, timeout/réseau et persistance d'ACK perdue.
- C3 : vérificateur Svix local sur raw body, fenêtre anti-replay, parsing après signature, statuts monotones et primitive SQL de callback corrélée par compte/référence fournisseur. Aucun endpoint public n'est créé.
- Sécurité d'activation : `apps/worker/src/main.ts` compose toujours `DisabledEmailDeliveryProvider`; la capacité reste `NOT_CONFIGURED`; la policy ne connaît toujours que `NONE|SIMULATOR`; aucun secret, compte, DNS, domaine, appel Resend ou email réel n'est introduit.
- Vérifications locales : installation figée réussie ; `pnpm check` vert sur une base PostgreSQL isolée (169 fichiers, 1 159 tests) ; parcours navigateur B10 vert (91/91) ; `pnpm build` vert (12/12 tâches). La preuve AGY finale et la CI sont conservées hors dépôt et reportées dans le compte rendu de PR.
