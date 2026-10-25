# FID-50 — Dossier de préparation à l'activation Resend

- Statut : **préparation B2A hors ligne — aucune activation autorisée**
- Version : 1.0
- Vérifié le : 2026-10-25
- Auteur : Codex, sous validation du propriétaire Fideleo
- Références : Jira FID-50, ADR-009 (**PROPOSÉE**)

Ce dossier décrit les preuves et décisions requises avant un éventuel essai contrôlé. Il ne
sélectionne aucun domaine, forfait, quota ou paramètre de production. Le worker conserve
`DisabledEmailDeliveryProvider`, la capacité publique reste `delivery=NOT_CONFIGURED`, et B2A
n'ajoute ni route publique ni secret ni appel Resend.

## Décision de domaine — aucune option adoptée

| Option | Atouts | Limites et risques | Décision requise |
| --- | --- | --- | --- |
| Sous-domaine Fideleo dédié, par exemple `news.<DOMAINE_VALIDÉ>` | Sépare la réputation marketing de la messagerie racine ; exploitation centralisée | Domaine réel non communiqué ; mutualise la réputation et le compte entre tenants | Propriétaire, domaine, identité From/Reply-To et règles multi-tenant |
| Sous-domaine dédié par tenant/commerçant | Isolation de réputation et d'identité | Plus de domaines, coût et opérations DNS ; limites du forfait à vérifier | Critères d'éligibilité, responsabilité DNS, budget et limites de domaines |
| Expéditeur propre à un commerçant premium | Marque et réputation propres | Onboarding, support, sécurité et conformité renforcés | À conserver comme option après validation commerciale, juridique et technique |

La recommandation à évaluer est un sous-domaine marketing dédié, mais elle n'est **pas adoptée**.
Un domaine ou sous-domaine préexistant ne doit pas perturber le courrier de la zone racine.

## Matrice de go/no-go

Une case sans preuve autorisée et revue produit un **NO-GO**. Les identifiants de preuve doivent
être opaques et non sensibles ; aucun email, secret, signature, corps de message, UUID client
global ou `providerKey` n'entre dans le rapport.

| Domaine | Preuves ou décisions attendues | Responsable de validation | État B2A |
| --- | --- | --- | --- |
| Identité | Domaine possédé ; vérification Resend distincte ; From et Reply-To cohérents avec le tenant | Propriétaire du domaine + sécurité | Manquant — NO-GO |
| DNS/authentication | Records fournis par Resend ; DKIM, SPF/MAIL FROM et alignement DMARC contrôlés ; Return-Path décidé | DNS + sécurité | Manquant — NO-GO |
| Environnements | Comptes/credentials test, staging et production isolés ; service account minimal ; rotation | Sécurité + exploitation | Manquant — NO-GO |
| Consentement | Consentement EMAIL append-only ; lien visible ; headers `List-Unsubscribe` et `List-Unsubscribe-Post` ; POST one-click tenant-scoped | Produit + juridique | Manquant — NO-GO |
| Suppressions | BOUNCED et COMPLAINED bloquent les envois ultérieurs | Produit + exploitation | Conception B1, preuve runtime manquante — NO-GO |
| Quotas | Caps tenant et Membership approuvés ; limite API documentée ; comportement atomique | Produit + exploitation | Valeurs ADR-009 non approuvées — NO-GO |
| Temps | Fuseau IANA du tenant et plage de silence explicitement décidés | Produit | Manquant — NO-GO |
| Coûts | Forfait, volume, budget, alerte et blocage de surconsommation | Propriétaire + finance | Manquant — NO-GO |
| Données | DPA, résidence/transferts, rétention et effacement revus | Juridique + sécurité | Manquant — NO-GO |
| Webhooks | Signature Svix sur body brut, fenêtre timestamp, anti-replay, déduplication, provenance tenant, retry durable/DLQ | Sécurité + exploitation | Aucun endpoint public en B2A — NO-GO |
| Résilience | Idempotence 24 h acceptée ; `UNKNOWN` supervisé ; aucun renvoi aveugle ; procédure incident | Exploitation | Conception B1, attestation runtime manquante — NO-GO |
| Activation | Kill switch global, pause tenant, destinataires de test contrôlés, déploiement préparé et approbation humaine | Propriétaire + exploitation | Manquant — NO-GO |
| Usage produit | Usage newsletter via `/emails`, consentement/désabonnement, conditions et prix courants confirmés | Produit + juridique + finance | Manquant — NO-GO |

## Runbook DNS et identité expéditeur

À exécuter uniquement après autorisation distincte de créer le domaine chez Resend et de modifier
la zone DNS :

1. Confirmer le domaine réellement détenu, l'environnement et le tenant ; faire approuver From et
   Reply-To. Ne pas substituer l'exemple `news.<DOMAINE_VALIDÉ>` à cette décision.
2. Ajouter le domaine dans le dashboard ou l'API Resend autorisée, puis récupérer les records
   **exactement affichés par Resend**. Ne jamais fabriquer de valeur SPF, DKIM, MX ou CNAME.
3. Examiner la zone existante et l'impact sur la messagerie racine. Publier seulement les records
   approuvés par le propriétaire DNS.
4. Vérifier séparément propriété/statut Resend, DKIM, SPF/MAIL FROM, DMARC/alignment et Return-Path.
   Conserver des références de preuve non sensibles ; une fixture `verified=true` ne vaut pas
   attestation externe.
5. Désactiver par défaut le tracking d'ouverture et de clic, puis documenter toute exception.
6. Rejouer le préflight hors ligne avec les références de preuves. Son meilleur verdict demeure
   `REVIEW_REQUIRED` et `readyForLive=false` jusqu'à une revue externe et un go-live séparé.

## Données, consentement et désabonnement

- Le consentement EMAIL reste une décision Fideleo append-only, tenant-scoped et vérifiée au
  dernier moment avant admission.
- Pour une newsletter via `/emails`, chaque message doit avoir un désabonnement visible ainsi que
  les deux headers de one-click ; le futur POST doit être tenant-scoped, idempotent et audité sans
  PII. Aucun endpoint n'est créé dans B2A.
- DPA, sous-traitants, résidence/transferts, rétention de 30 jours annoncée pour les offres
  standard au jour de la vérification, et effacement nécessitent une revue juridique. Cela ne
  constitue pas une affirmation de conformité RGPD.
- Les tests futurs sont limités à des destinataires contrôlés, après approbation explicite.

## Sécurité, résilience et exploitation

- Utiliser des credentials et un compte fournisseur distincts par environnement, un coffre de
  secrets et un service account au moindre privilège. Ne jamais placer une valeur de secret dans
  un manifeste ou un diagnostic.
- Vérifier les callbacks sur le body brut et les headers Svix, appliquer une tolérance timestamp,
  empêcher les replays, dédupliquer l'event id, préserver la provenance tenant et prévoir retry
  durable, DLQ et rétention. Aucun webhook public n'est exposé par cette PR.
- La planification et les derniers contrôles quota/consentement/suppression restent chez Fideleo.
  Le crash entre admission et HTTP demeure ambigu. Une référence connue suivie d'un `404` reste
  `UNKNOWN` ; après la fenêtre d'idempotence Resend de 24 h, ne jamais renvoyer à l'aveugle.
- Spécifier avant activation un kill switch global et une pause tenant. Journaliser uniquement des
  agrégats sans PII ; mesurer débit, rejets, bounces/complaints et `UNKNOWN` stale ; définir alertes
  et procédure d'incident.

## Décisions humaines encore requises

Le propriétaire doit dater, versionner et approuver : domaine/sous-domaine et DNS ; identité
expéditeur ; compte et plan Resend ; coût, volume et plafond ; caps tenant/Membership ; fuseau IANA
et silence ; consentement/opt-out ; DPA, transferts et rétention ; conditions fournisseur ; compte
sandbox et destinataires de test ; staging contrôlé. Une autorisation séparée est ensuite requise
pour chaque étape domaine/DNS/clé, essai réel, puis go-live. La fin de B2A n'autorise pas B2B.

## Sources Resend consultées

Consultation ciblée le **2026-10-25** ; prix et conditions devront être revérifiés au moment de la
décision :

- [Verified Domains](https://resend.com/docs/dashboard/domains/introduction) — possession et
  vérification obligatoires ; recommandation de sous-domaines pour segmenter la réputation.
- [Create Domain API](https://resend.com/docs/api-reference/domains/create-domain) — la réponse
  expose statut et records ; ces valeurs provider-specific doivent être récupérées après création
  autorisée, jamais inventées.
- [Idempotency Keys](https://resend.com/docs/dashboard/emails/idempotency-keys) — clés conservées
  24 heures et recommandation d'un identifiant unique par requête.
- [Verify Webhook Requests](https://resend.com/docs/webhooks/verify-webhooks-requests) — secret de
  signature, body brut obligatoire et risque explicite de replay.
- [Pricing](https://resend.com/pricing?product=marketing) — distinction `/emails` transactionnel et
  `/broadcasts` marketing ; newsletter via `/emails` possible avec consentement, lien visible et
  headers de désabonnement ; quotas, rétention, domaines et prix dépendent du plan courant.

## Propriété du moteur B2A

`evaluateResendActivationReadiness` est un évaluateur pur de cohérence statique. Il ne lit ni DNS,
ni HTTP, ni SDK, ni variable d'environnement, ni fichier, ni base, et n'accepte que des déclarations
synthétiques. Les absences produisent `BLOCKED` ou `ACTION_REQUIRED`; même un manifeste complet
produit `REVIEW_REQUIRED` et `readyForLive=false`. Ce rapport ne constitue jamais une preuve de
vérification Resend ou une permission d'envoi.
