# FID-50 — B2A · Préparation sécurisée de l'activation Resend (OFFLINE, sans envoi)

> **Handoff de développement — 20 octobre 2026**
>
> **Jira :** https://qliktable.atlassian.net/browse/FID-50 — `In Progress`.
> **Base Git de départ :** `main` / `a3ea060f15a897a45b65e11706cabd8c2f4bcc0f` (PR #48 Resend B1 offline, CI post-merge #39423996815 SUCCESS).
> **Branche créée :** `feature/FID-50-resend-b2-readiness` à partir de cette base.
> **Décision utilisateur :** « next » = avancer dans **la préparation technique B2**. L'utilisateur **n'a pas communiqué de domaine expéditeur, de budget ni de politiques d'activation** ; ne pas les inventer. Resend a été validé comme **cible de développement**, non comme prestataire envoi réel ou abonnement autorisé.
> **Périmètre autorisé :** préflight/diagnostic et garde-fous **locaux, déterministes et sans effet réseau**, documentation d'exploitation, tests, commit/push/PR. **Aucun compte Resend, domaine, clé, API externe, email réel/test, DNS écrit, webhook public, déploiement, merge ou décision ADR acceptée.**

## 0. Sources de vérité et reprise propre

Lire dans cet ordre, sans scanner le monorepo ni charger `backlog.json` : `AGENTS.md`, `CODEX_HANDOFF.md`, `docs/codex/tasks/FID-50.md`, `docs/codex/tasks/FID-50-B1-RESEND.md`, ce fichier, `docs/decisions/FID-50-email-provider-evaluation.md`, `docs/adr-009.md` (**PROPOSÉ**), puis code ciblé `packages/domain/src/communications/email-delivery.ts`, `apps/worker/src/resend-email-delivery-provider.ts`, `apps/worker/src/resend-webhook-verifier.ts`, `apps/worker/src/main.ts`, `packages/config/src/index.ts`, `packages/database/migrations/0049_fid_50_resend_offline_adapter.sql` et tests correspondants.

Vérifier `git status --porcelain`, `git worktree list`, `git branch --show-current`, `git fetch origin`, `git log -10 --oneline`, et que `origin/main` correspond à la baseline. Utiliser un **nouveau worktree Codex propre** si le principal est sale. Préserver absolument le worktree Gemini existant, les modifications utilisateur et toutes les branches ; aucun `reset --hard`, `git clean`, stash destructif ni force-push. Si main a avancé, comparer et adapter la base proprement, sans écraser le travail.

## 1. Contrainte produit : B2A n'est PAS le go-live

**Dans la composition principale `apps/worker/src/main.ts`, conserver exclusivement `new DisabledEmailDeliveryProvider()`.** Il n'existe actuellement ni transport Resend live ni connexion API fournisseur. Ne pas câbler une activation, même derrière un seul flag/env ; une preuve « préflight OK » ne doit **jamais** produire un `send()` réel.

`delivery=NOT_CONFIGURED` dans les capacités publiques reste inchangé. `ADR-009` global reste **PROPOSÉ** : caps `1/jour, 3/7j`, plages `21h–9h`, politique de rétention, domaine, opt-out, budget et fournisseur d'identité expéditeur **non approuvés pour la production**.

**Ne pas introduire de nouveau flux public** (`POST /webhooks/resend`, `/unsubscribe`, `/send`, `/activate`) ni de nouveau rôle/permission. Les règles existantes restent la référence. Aucune migration nouvelle si une projection pure suffit. Ne pas changer les migrations historiques 0001–0049.

## 2. B2A attendu — moteur de préflight OFFLINE uniquement

Créer, si possible dans `packages/domain/src/communications/` ou `packages/config/` selon l'architecture existante, une **évaluation pure, typée et déterministe de préparation à l'activation**, sans dépendance à Resend SDK, HTTP, DNS, fichiers locaux, variables d'environnement secrètes ou base de données.

**Entrées** : un jeu synthétique/manifest de **preuves déclaratives** et un `tenant` identifié de manière interne, notamment :
- identité expéditeur et domaine/sous-domaine proposés ; preuve de propriété et statut de vérification distincts ;
- expéditeur `From`, `Reply-To` et cohérence de domaine/tenant ; comptes fournisseur par environnement isolés ;
- attestations DKIM, SPF/MAIL FROM, DMARC/alignment, reçues explicitement d'une source autorisée **ultérieurement**, jamais déduites par regex ni simulées comme preuves réelles ;
- contrôles consentement EMAIL et opt-out (lien visible + headers `List-Unsubscribe` et `List-Unsubscribe-Post`, flux un-click POST à spécifier ultérieurement), et suppressions BOUNCED/COMPLAINED ;
- quotas tenant/Membership **explicitement approuvés**, rate limits du fournisseur, fuseau IANA tenant et plage de silence **décidés**, budget et surconsommation contrôlée ;
- rétention, DPA, transferts, destinataires de test approuvés, supervision `UNKNOWN` et incident response ;
- webhook Resend signé sur body brut, replay/dédup, secret géré en coffre (ne pas passer la valeur), provenance/tenant, retry/durabilité de l'ingestion ;
- kill switch global, pause tenant, service account minimal, séparation test/staging/prod, approbation humaine et preuve de déploiement préparé ;
- confirmation du **mode marketing / usage de `POST /emails`** et des conditions de la newsletter au moment du vrai lancement ; la page pricing sépare les produits `/emails` et `/broadcasts`. Aucune affirmation de conformité automatique.

**Sorties** :
- rapport déterministe versionné (ou sérialisable) de type `BLOCKED / ACTION_REQUIRED / REVIEW_REQUIRED` avec `code`, `severity`, justification courte et IDs de preuve **non sensibles** ; `readyForLive=false` dans tous les cas B2A où l'approbation réelle manque.
- Surtout : les éléments manquants ne deviennent **jamais des valeurs par défaut acceptées**. Aucun rapport `PASS` du moteur offline ne signifie qu'un domaine réel est vérifié ni qu'un email peut partir.
- Une entrée « domaine vérifié=true » fournie dans une fixture n'est pas une attestation externe authentifiée. Distinguer strictement **cohérence statique** et **preuve/autorisation runtime**.
- Le générateur de diagnostic doit éviter les emails/adresses clients, secrets, signature de webhook, UUID client global, `providerKey` interne et corps de message dans ses erreurs/logs/rapports.
- S'il faut une vérification DNS, l'exécuter **uniquement sur fixtures de records** ; ne faire aucun `dig`, `nslookup`, HTTP ni publication de zone. Les enregistrements DNS exacts ne se devinent pas : les récupérer de Resend **après** autorisation et création de domaine réelle.

**Tests** : domaine absent → BLOCKED ; domaine hors expéditeur → BLOCKED ; domaine non vérifié → BLOCKED ; secret/callbacks absents → BLOCKED ; quota ou timezone non approuvés → BLOCKED ; DPA/budget/opt-out absents → BLOCKED ; tenant d'un autre compte → BLOCKED ; tous champs de fixture remplis mais aucune preuve réelle → reste `REVIEW_REQUIRED` et `readyForLive=false`. Entrées invalides rejetées ; test de non-fuite PII. Le module n'importe jamais `ResendTransport` et n'effectue aucun appel réseau.

## 3. Document de décision et runbook (obligatoire)

Produire `docs/decisions/FID-50-resend-activation-readiness.md` en privilégiant une **matrice de décisions** courte et exploitable :
- Proposition **non adoptée** : sous-domaine dédié aux communications marketing Fideleo (forme `news.<DOMAINE_VALIDÉ>` *uniquement comme exemple*, **jamais domaine attribué réel**). Comparer avec sous-domaine dédié par tenant/commerçant, incluant limites/coût et réputation ; garder possible un expéditeur par commerçant premium après validation.
- DNS : ordre de vérification du domaine dans Resend, récupérer **les records réellement affichés par son API/dashboard**, valider DKIM/SPF/DMARC, config Return-Path, domaines `From`/Reply-To, tracking désactivé par défaut. **Ne pas publier de DNS ni fabriquer de valeurs SPF/DKIM**. Pour un sous-domaine préexistant, ne pas perturber la messagerie racine.
- Données : DPA/résidence/retention et effacement ; consentement append-only Fideleo, désabonnement one-click tenant-scoped. Aucun avertissement « RGPD conforme » sans vérification juridique.
- Risques : quota intra-tenant atomique, planification Fideleo jusqu'au dernier contrôle, crash entre admission et HTTP, `UNKNOWN` après fenêtre d'idempotence Resend **24 heures**, refus `404` sur référence connue => UNKNOWN, no blind resend, bounce/complaint blocks.
- Auth sécurité : credentials par environnement, secret manager, sender account isolation, changement de clé, signature webhook Svix raw-body, tolérance timestamp, dedup, rate limit, suppression de secrets, DLQ/retention de callbacks, pas de webhook public dans cette PR.
- Exploitation : bouton de pause global **à spécifier** (aucun véritable bouton/UI sans décision), journal d'audit agrégé sans PII, métriques débit et échecs, alerte UNKNOWN stale, échantillon d'envoi **uniquement sur destinataires contrôlés APRÈS décision distincte**.
- Go/no-go : liste des **décisions de l'utilisateur** ; date/version/auteur, coûts/volume, sender/plan/domain/DNS, caps, silence IANA, opt-out, DPA, conditions fournisseur, staging et go-live ; toute absence = refus de mise en service.
- Consigner les pages Resend officielles réellement consultées et leur date de vérification.

Documentation officielle (à vérifier et citer de façon ciblée, pas de copier-coller massif) :
- Domaine à posséder/vérifier, réputation des sous-domaines : https://resend.com/docs/dashboard/domains/introduction
- Domaine/API records reçus : https://resend.com/docs/api-reference/domains/create-domain
- Idempotence 24 h : https://resend.com/docs/dashboard/emails/idempotency-keys
- Vérification webhook raw body : https://resend.com/docs/webhooks/verify-webhooks-requests
- Tarifs et distinction marketing/transactionnel : https://resend.com/pricing?product=marketing

## 4. Validation CI et audit automatisé AGY avec budget IA

**Codex High** est développeur/coordinateur. Il travaille par checkpoints cohérents ; tests ciblés avant toute revue, `pnpm install --frozen-lockfile`, `pnpm check`, `pnpm build` conformément à `AGENTS.md` si du code est ajouté. PR ouverte non-draft avec `Jira: FID-50` et `ADR: ADR-009`. Aucun merge ni Jira par Codex.

**Gemini via AGY** : conserver l'agent local **sans outils** `fideleo-static-review` et détection exacte du modèle `agy models` (préférer `gemini-4-argon-high` s'il est présent ; `gemini-3.8-flash-high` seulement s'il est explicitement disponible, signaler son niveau). Aucun nouvel agent tiers, aucun accès worktree dans AGY, aucun `RunCommand`, `--dangerously-skip-permissions`, `command(*)` ou `--effort`.

Pour optimiser le coût, **un seul appel AGY final** après commit+push et CI du nouveau SHA, et **au plus une nouvelle revue delta** en cas de correctifs P1/P2, mais **maximum deux appels au total** pour B2A, puis STOP. Préassembler dans Codex un prompt statique autonome au SHA exact : *diff + 2-3 extraits d'architecture + matrice de tests*, taille recommandée **≤40–50 k caractères**, jamais repo complet ni fichiers de secrets. Depuis dossier temporaire vide :
```bash
agy --agent fideleo-static-review \
  --model gemini-4-argon-high \
  --mode plan --sandbox --output-format json --print-timeout 8m \
  -p "$PROMPT" > "$REPORT_JSON" 2> "$REPORT_STDERR"
```
Adapter `--model` uniquement d'après `agy models`. Pré-checks `git` et modèle **avant** tout appel IA ; cache par (base SHA, HEAD SHA, modèle, scope). Analyser retour code 0, `status=SUCCESS`, `response`/structured output non vide, `denied_actions=[]`, `tool_calls=0`, verdict explicite et findings P1/P2/P3. Sinon `INCONCLUSIVE`, jamais PASS. Rapports bruts, SHA-256, tokens `input/output/thinking/total` et temps sous `~/.local/state/fideleo/agy-review/`; ne rien écrire dans Git contenant des secrets.

**Revue GitHub Codex d'abord**, corriger les P1/P2 confirmés avant de consommer AGY. Si AGY émet P1/P2, corriger et revoir **seulement le delta** dans la deuxième invocation. Pas de troisième appel automatique, pas de merge si inconclusif.

## 5. Livrable et gates

1. Code de preflight **pur / lecture seule et inoffensif**, tests de refus stricts ; **ou** si code prématuré au regard des décisions manquantes, fournir uniquement runbook/matrice avec justification documentée. Ne pas créer de tables/endpoint pour prétendre à une readiness inexistante.
2. PR avec documentation Resend et éléments de preuve locaux, CI GH verte au SHA exact, revue AGY réellement exécutée ou explicitement INCONCLUSIVE. Ne pas commencer FID-51 ni FID-76.
3. Toujours `DisabledEmailDeliveryProvider` dans `apps/worker/src/main.ts`, `delivery=NOT_CONFIGURED`, aucun nouveau secret de prod, ni route publique, ni transport externe actif, ni migration rétroactive.
4. **La fin B2A n'autorise pas B2B (staging/live).** Le propriétaire doit ensuite préciser **le domaine qu'il détient**, le budget/plafond, les valeurs consentement/quotas/quiet-hours, opt-out/DPA, le compte sandbox et les destinataires de test, puis donner autorisation explicite pour domaine/DNS/clé et test réel ; go-live nécessite une décision ultérieure distincte.
5. Statut Jira FID-50 reste `In Progress` tant qu'il n'y a pas de vrais envois contrôlés et validés.

**Dernière ligne du rapport Codex :** `FIDELEO_B2A_READINESS_AGY_READY` seulement si tests/CI/AGY validés au nouveau SHA ; sinon `FIDELEO_B2A_READINESS_AGY_INCONCLUSIVE`.
