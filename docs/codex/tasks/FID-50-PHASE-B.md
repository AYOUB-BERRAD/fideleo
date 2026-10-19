# FID-50 — Phase B · Fournisseur EMAIL : choix, conformité d'intégration et gates

> **Handoff de reprise 2026-10-18.** Jira : https://qliktable.atlassian.net/browse/FID-50, `In Progress`. Parent FID-9.  
> **Main vérifié :** `ca7b4cc7ed57ec9d1ce77dc5b02e2aad4e299541` (PR #46, Phase A terminée).  
> **Branche Phase B de cadrage :** `feature/FID-50-phase-b-provider-gates` créée depuis ce main.  
> **Décision active :** l'ADR-009 global reste **PROPOSÉ**. Aucun fournisseur n'est choisi ou autorisé, aucun envoi live, domaine expéditeur, webhook public, paiement ou déploiement autorisé par le présent GO. L'utilisateur a demandé **Codex orchestrateur + `agy` réellement exécuté**.

## 0. Préconditions et sources de vérité

Lire dans l'ordre : `AGENTS.md`, `CODEX_HANDOFF.md`, `docs/12-handoff.md`, `docs/codex/tasks/FID-50.md`, le présent document, Jira FID-50, `docs/08-adrs.md`, `docs/adr-009.md`, `docs/adr-009-fid-49-internal.md`, puis les fichiers de code directement pertinents.

Vérifier **avant toute opération** : `git status`, `git branch --show-current`, `git log -10 --oneline`, `git worktree list`, `git fetch origin` (si réseau autorisé), le SHA distant `main` et la branche B. Préserver tous les worktrees et modifications locales ; si le worktree principal est sale, créer un worktree propre distinct. Ne jamais reset/stash/clean/force-push destructeur. Si `main` a avancé, comparer et signaler les dépendances avant de travailler.

Le code Phase A est **déjà dans main** : `0047_fid_50_communications_delivery.sql`, `0048_fid_50_delivery_claim_conflict.sql`, `packages/database/src/communications-delivery.ts`, `packages/domain/src/communications/email-delivery.ts`, `apps/worker/src/communications-delivery-poller.ts`, `apps/worker/src/main.ts`, tests PostgreSQL/RLS/worker. Ne pas le réimplémenter ni modifier une migration historique appliquée. `DisabledEmailDeliveryProvider` reste le fournisseur runtime. `delivery=NOT_CONFIGURED`.

## 1. Étape B0 — décision d'intégration **sans risque**, autorisée maintenant

Produire un **dossier de choix fournisseur** versionné dans `docs/decisions/FID-50-email-provider-evaluation.md` :

1. Comparer au moins **Resend** et **Brevo**, puis une alternative (ex. AWS SES) uniquement si utile. Vérifier dans la documentation **officielle datée** le canal approprié pour **des campagnes marketing consenties multi-tenant**, pas seulement les emails transactionnels. Ne choisir aucun produit automatiquement.
2. Confronter chaque candidat à nos invariants : destinataire/tenant, expéditeur personnalisé par commerçant, gestion de domaine/DKIM/SPF/DMARC, opt-out Fideleo et côté fournisseur, consentement actualisé **juste avant l'effet externe**, fenêtre de planification, quotas par Membership/transverses, refus CLOSED/erased, sécurité des PII, supervision et coût/limites.
3. **Idempotence et timeout ambigu** : documenter l'endpoint et la portée de la clé, TTL exact, comportement des requêtes concurrentes, récupération par provider reference et par clé avant ACK, recherche/lookup, statut UNKNOWN après expiration du TTL, callback tardif ou manquant. **Une clé limitée dans le temps ne suffit pas à prouver l'absence de doublon après expiration** : si le provider ne peut prouver NOT_FOUND, blocage avec réconciliation manuelle, sans second send aveugle.
4. **Marketing / transactional** : Resend sépare `/broadcasts` et `/emails`, mais sa FAQ autorise explicitement une newsletter via `/emails` avec consentement, lien visible et headers `List-Unsubscribe`/`List-Unsubscribe-Post`. Une Broadcast hébergée chez le fournisseur, programmée d'avance, peut rendre impossible le contrôle d'éligibilité Fideleo au **dernier instant par Membership**. Ce risque doit être traité explicitement (pas d'affirmation non démontrée). Brevo distingue également transactional/campaigns. Documenter un design qui conserve la vérité et l'admission côté Fideleo sans détourner les conditions d'usage du fournisseur.
5. Vérification webhook : algorithme de signature et canonicalisation raw body, timestamp/replay, dédup event ID, erreurs et retrait, provenance tenant, monotonie des états. Aucun endpoint public avant décision.
6. Protection : pas de PII/credentials/secret dans les logs, durées de rétention, résidence et sous-traitance documentaire à valider en fonction des marchés ; ne jamais revendiquer une conformité juridique acquise.
7. Décision explicite demandée : fournisseur + mode marketing adapté + domaine expéditeur + opt-out + quotas par défaut + heures silencieuses/fuseau + politique de conservation + environnement de test + coût éventuel. Résultat de B0 : **comparaison, risques, recommandation conditionnelle**, pas un ADR accepté.

Sources officielles de départ (vérifier les pages et limites actuelles, ne pas déduire des garanties absentes) :
- Resend idempotence 24 h pour `/emails` : https://resend.com/changelog/idempotency-keys
- Resend : distinction `/broadcasts` / `/emails` et conditions newsletter via `/emails` : https://www.resend.com/pricing?product=marketing
- Resend Broadcasts marketing : https://resend.com/blog/broadcast-api
- Resend signatures/webhooks : https://resend.com/changelog/managing-webhooks-via-api
- Brevo : idempotence UUID 30 min sur `/v3/smtp/email`, unitaire ou `messageVersions` : https://developers.brevo.com/docs/heterogenous-versions-batch-emails
- Brevo send transactional : https://developers.brevo.com/reference/send-transac-email

## 2. Utilisation **réelle et obligatoire** de Gemini via agy

L'utilisateur ne demande pas une revue Gemini fictive. **Codex doit lancer réellement `agy` sur sa machine**, et fournir le journal/sortie du modèle exact. Ce travail ne peut être déclenché par une simple mention dans un rapport.

À l'issue du premier brouillon B0, effectuer une unique revue indépendante de conception (pas de boucle inutile) :
- Exécuter `command -v agy`, `agy --version`, puis `agy models`. Sélectionner par identifiant exact le premier modèle réellement annoncé dans cet ordre : `gemini-4-argon-high`, sinon `gemini-3.8-flash-high`. Si aucun des deux n'est présent, arrêter avec preuve `INCONCLUSIVE` ; ne jamais appeler un modèle absent.
- Créer un worktree Gemini **propre** sur le SHA exact **poussé**, distinct du worktree Codex ; vérifier le status avant/après, aucune écriture permise. Ne jamais `chmod -R`, ni `--dangerously-skip-permissions`.
- Avant une revue headless, autoriser uniquement la commande de lecture nécessaire dans `~/.gemini/antigravity-cli/settings.json` avec la règle AGY `command(regex:git diff .*)`. Ne jamais autoriser `command(*)`.
- Limiter le contexte au dossier fournisseur et aux fichiers Phase A `packages/domain/src/communications/email-delivery.ts`, `packages/database/src/communications-delivery.ts`, `apps/worker/src/communications-delivery-poller.ts`, `0047`/`0048` et aux ADR pertinents. Passer le SHA exact, le merge-base et le diff. Éviter `backlog.json` entier et le scan global.
- Exécuter `agy` en mode headless avec `--model <modèle sélectionné> --output-format json -p "<prompt de revue>"`. Ne jamais combiner `--model` et `--effort` : le niveau est déjà porté par l'identifiant du modèle. Enregistrer l'enveloppe dans `~/.local/state/fideleo/agy-review/FID-50-phase-b-<SHA>-<modèle>.json`. **Lire l'enveloppe : `status=SUCCESS`, `response` non vide, modèle réellement servi et `usage.input_tokens/output_tokens/total_tokens` si fournis**. En cas d'absence de binaire, authentification, soft-deny, capacité ou sortie incomplète : STOP avec preuve et `INCONCLUSIVE`, jamais PASS. Si Flash est utilisé en fallback, le signaler explicitement sans prétendre à une revue Argon.
- Le rapport Gemini doit rechercher **les fausses équivalences marketing/transactionnel, l'absence de lookup par clé et la différence entre admission et effet externe** ; classer P1/P2/P3 avec preuves, ne pas inventer.
- Codex vérifie chaque finding avant modification, répond aux faux positifs par justification et rejoue Gemini au maximum **trois cycles** seulement pour de vraies corrections. Cache par SHA/base/modèle ; ne pas repayer une revue du même SHA. La revue finale après implémentation (si autorisée) utilise `fideleo-gemini-review <branche> --mode final` si les hooks natifs sont installés et approuvés ; relever également le JSON de résultat et les tokens.
- Produire un résumé avec **commande réellement exécutée, modèle, SHA, chemin du rapport, statut et usage**. Ne jamais écrire « Gemini PASS » sans preuve. Le fait qu'un modèle `agy` ait révisé n'est ni une validation juridique, ni une CI verte.
- Considérer la revue comme invalide et son verdict comme `INCONCLUSIVE` si `response` est vide ou si l'enveloppe contient des `denied_actions`. Corriger la configuration avant toute nouvelle revue, dans la limite globale de trois cycles.

Un `AGENTS.md` global ou hook installé ne remplace pas cette preuve ; vérifier le `/hooks` Codex si nécessaire, sans contourner la confiance des hooks.

## 3. Gate B1 — implémentation réelle bloquée par décision métier

**Ne pas coder d'adaptateur live ni d'appel réseau réel tant que l'utilisateur n'a pas nommé et validé le fournisseur** et le type de message autorisé. Après décision seulement, Codex pourra sur cette branche ou une branche dédiée :

- Implémenter un adaptateur **désactivé par défaut**, avec configuration serveur-only opt-in et validation d'identité expéditeur.
- Tests de contrat avec mock HTTP local strictement `localhost`, fixtures anonymes, absence de secrets ; domaine et webhook inexistants en test.
- Garantir que les décisions de consentement/Customer/Staff/scope sont réévaluées au dernier point contrôlable avant l'émission HTTP, sans promettre d'annulation d'un message déjà accepté.
- Vérifier que le modèle de quota, les limites IANA/DST, l'idempotence et la réconciliation résistent aux crashs et délais de réponse du provider choisi.
- Qualifier l'authentification de callbacks et les règles d'opt-out, sans enregistrer raw PII dans une inbox longue durée.
- Demander **une autorisation encore distincte** pour **tout test API réel, webhook ouvert, envoi, achat ou déploiement**.

Jusqu'à la décision, B0 peut être commité/poussé comme document et éventuellement PR de conception, mais **FID-50 reste In Progress** ; aucun merge B1, déploiement ou Jira Done.

## 4. Critères de sortie et rapport

B0 est considéré livré lorsque :
- Dossier fournisseur précis, sources officielles et conclusion sur les **gates non décidés**.
- AGY exécuté effectivement : JSON, SHA exact, modèle, tokens, findings et statut, ou preuve `INCONCLUSIVE`.
- Diff Git borné, aucune régression, aucun code SQL/transport ajouté sans décision, aucune modification des migrations 0001–0048.
- Vérifications documentaires ciblées puis `pnpm check` / `pnpm build` seulement si du code a changé (ne pas relancer inutilement 1 136 tests pour une mise à jour documentaire).
- Si PR ouverte : body `Jira: FID-50` et `ADR: ADR-009`, explication « ADR proposed, B0 only », PR ouverte non-draft, sans merge.

Ne pas modifier Jira, accepter d'ADR, déclencher paiement, créer un compte fournisseur, envoyer de message, déployer, modifier FID-51/76 ou utiliser Claude/AGT. `main` et toutes les branches de l'utilisateur restent intacts. ChatGPT effectue la revue finale, gère merge/Jira seulement après accord.

**Dernière ligne du rapport Codex :** `FIDELEO_B0_AGY_REVIEW_COMPLETE` **uniquement si `agy` a réellement tourné et rendu un résultat valide** ; sinon `FIDELEO_B0_AGY_REVIEW_INCONCLUSIVE`.
