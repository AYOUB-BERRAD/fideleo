# FID-50 — Évaluation du fournisseur EMAIL (Phase B0)

| Métadonnée | Valeur |
| --- | --- |
| Statut | **Dossier de décision — aucun fournisseur sélectionné** |
| Date de vérification | 2026-10-19 |
| Jira | FID-50 (aucune modification Jira dans B0) |
| ADR associé | ADR-009, toujours **PROPOSÉ** |
| Base technique | Phase A sur `main` (`ca7b4cc7ed57ec9d1ce77dc5b02e2aad4e299541`) |
| Portée | Marketing EMAIL consenti, multi-tenant, sans envoi réel |

## 1. Verdict B0

Le dossier est prêt à être soumis à décision, mais **aucun fournisseur n'est autorisé** par
B0. Aucun candidat ne démontre aujourd'hui, dans sa documentation publique, toutes les
garanties attendues par le port Phase A, notamment une recherche fiable par
`providerKey` après un timeout ambigu.

La recommandation conditionnelle est la suivante :

1. instruire **Resend en premier** dans un spike contractuel sans envoi réel : sa FAQ
   autorise une newsletter via `/emails` si chaque destinataire a consenti, dispose d'un
   lien de désabonnement visible et reçoit les headers `List-Unsubscribe` et
   `List-Unsubscribe-Post` ; le fit métier, données et coût reste à valider ;
2. conserver **Brevo** comme alternative si la résidence de la base contacts dans l'Union
   européenne devient prioritaire, sous réserve de résoudre l'idempotence courte et
   l'authentification des webhooks ;
3. ne retenir **AWS SES** que si l'équipe accepte une intégration AWS plus lourde et un
   traitement manuel permanent des résultats ambigus : SES ne fournit pas de clé
   d'idempotence de send et documente qu'un appel en erreur peut exceptionnellement avoir
   été accepté.

Ce classement n'est **pas** un choix fournisseur. Le GO B1 requiert les décisions listées
en section 11 et une validation explicite de l'utilisateur.

## 2. Invariants Fideleo à préserver

La Phase A est un control plane désactivé par défaut :

- `DisabledEmailDeliveryProvider` reste le runtime ; `delivery=NOT_CONFIGURED` ;
- l'unité de décision et de quota est le couple tenant/Membership, jamais une adresse
  globale ;
- l'admission SQL recontrôle campagne/version/recipient, scope des acteurs, Membership et
  Customer `ACTIVE`, dernier consentement EMAIL `GRANTED`, heures silencieuses et quotas ;
- `providerKey` est une clé **interne** unique et sans adresse ni contenu, mais sa valeur
  Phase A contient des UUID métier corrélables : elle ne doit jamais sortir de Fideleo ;
- une exception réseau après l'appel externe devient `UNKNOWN`, jamais un second send
  aveugle ;
- `lookup(providerKey)` doit produire `OBSERVED`, un `NOT_FOUND` prouvé, ou `UNKNOWN` ;
- les callbacks sont dédupliqués par `(tenant_id, provider_event_id)` et les états
  terminaux ne doivent pas régresser ;
- les tables Phase A ne contiennent ni adresse, ni corps de message, ni credential.

Une future implémentation devra donc ajouter, hors de B0, une résolution serveur-only du
destinataire et du contenu **après** admission, sans élargir la donnée stockée dans le
control plane.

### Admission et effet externe ne sont pas équivalents

L'admission Fideleo autorise un appel à un instant donné. L'effet externe commence quand
le fournisseur accepte le message. Une campagne hébergée et planifiée chez le fournisseur
déplace cet effet hors du contrôle Fideleo : un consentement retiré, un Membership fermé
ou un Customer effacé entre la planification et l'émission ne pourrait plus être bloqué
individuellement avec la preuve actuelle.

Le mode cible doit donc garder chez Fideleo le fan-out, la planification et la dernière
admission par Membership. L'appel fournisseur doit être immédiat après cette admission.
Si le fournisseur impose son endpoint « campagne » pour le marketing, il faut prouver que
ce dernier accepte cette granularité et ne reprend pas ultérieurement la décision de
destinataire. À défaut, le candidat est bloqué.

## 3. Comparaison synthétique

| Critère | Resend | Brevo | AWS SES |
| --- | --- | --- | --- |
| Canal marketing officiel | Broadcasts (`/broadcasts`) avec segments, programmation et URL de désabonnement | Email Campaigns (`/emailCampaigns`) avec listes/segments et programmation | `SendEmail` + contact lists/topics ; pas de produit de campagne hébergée comparable dans SES |
| Canal unitaire | `POST /emails` ; la FAQ autorise les newsletters consenties avec lien visible et headers de désabonnement | `POST /v3/smtp/email`, documenté comme transactionnel ; ne pas en déduire seul que le marketing y est autorisé | `POST /v2/email/outbound-emails` |
| Admission Fideleo au dernier instant | Compatible avec un `/emails` par Membership respectant les exigences newsletter ; une Broadcast programmée ne convient pas | Une Campaign programmée ne convient pas ; l'usage marketing de l'API transactionnelle reste à confirmer | Fan-out Fideleo possible, mais sans idempotence de send |
| Idempotence documentée | `/emails` et batch, clé 1–256 caractères, même payload, TTL 24 h ; 409 pour payload différent ou requête concurrente | `POST /v3/smtp/email` unitaire ou avec `messageVersions`, UUID, TTL 30 min ; doublon rejeté | Aucune clé cliente documentée sur `SendEmail` |
| Lookup après timeout par clé | Non documenté. GET seulement par email ID, obtenu après ACK | Non documenté. Recherche des logs par email/template/messageId, pas par clé | Non documenté ; SES demande de conserver le mapping avec son Message ID après ACK |
| Webhook | Signature sur raw body avec `svix-id`, timestamp et signature ; replay/dédup requis côté Fideleo | IP allowlist ou secret statique Basic/Bearer/header ; aucune signature de payload horodatée documentée sur la page officielle | Événements via SNS/EventBridge ; intégrité IAM/SNS, dédup et absence d'ordre à traiter |
| Multi-tenant / domaines | Plusieurs domaines ; limites et add-on selon plan. Isolation Fideleo à construire | Domaines/senders gérés par compte ; isolation Fideleo à construire | Fonction Tenants native, identités/configuration sets et réputation par tenant, régionale |
| Opt-out | Placeholder Broadcast et suppressions/événements ; miroir obligatoire vers Fideleo | Campaigns, listes et événements unsubscribe ; miroir obligatoire vers Fideleo | Contact lists/topics et `ListManagementOptions` ; miroir obligatoire vers Fideleo |
| Résidence/rétention publique | Données stockées aux États-Unis ; région d'envoi distincte ; email/logs 30 jours sur Free/Pro/Scale | Base de données annoncée dans l'UE (OVH France/Allemagne, Google Cloud Belgique) ; durée exacte à contractualiser | Choix de région pour les ressources, avec responsabilités AWS et services annexes ; rétention à concevoir |
| Coût/limites | Pro affiché 20 USD/mois pour 50k emails ; Scale 90 USD/mois pour 100k ; domaines additionnels 20 USD/mois par lot de 100 | Plans et crédits couvrent marketing + transactionnel ; prix dépend du volume et des contacts, devis/console à figer | Tarification à l'usage ; coût SES + tenants + SNS/CloudWatch/KMS éventuels |
| Conclusion B0 | **Premier candidat de spike, non sélectionné** | **Alternative UE, non sélectionnée** | **Alternative infrastructure, non sélectionnée** |

Les prix sont indicatifs au 2026-10-19 et ne constituent ni devis ni autorisation de coût.

## 4. Analyse détaillée par candidat

### 4.1 Resend

#### Marketing et admission

L'API Broadcast crée une campagne sur un `segment_id`, peut envoyer immédiatement avec
`send=true` ou programmer avec `scheduled_at`, et expose
`{{{RESEND_UNSUBSCRIBE_URL}}}`. Cette capacité est utile pour un produit marketing
classique, mais la programmation hébergée ne peut pas démontrer le recontrôle Fideleo au
dernier instant par Membership.

`POST /emails` est compatible avec un fan-out Fideleo et possède la meilleure idempotence
publique des candidats. La FAQ Resend autorise explicitement une newsletter par cet
endpoint, à condition que les destinataires aient consenti, que le message contienne un
lien de désabonnement visible et que Fideleo ajoute `List-Unsubscribe` et
`List-Unsubscribe-Post`. Chaque destinataire consomme alors le quota transactionnel. Ces
conditions ne remplacent ni la décision métier/compliance Fideleo, ni la dernière admission
par Membership, ni la validation du coût.

#### Idempotence et réconciliation

- portée : `POST /emails` et `POST /emails/batch`, clé liée à la clé **et** au payload ;
- TTL : 24 heures ;
- concurrence : `409 concurrent_idempotent_requests`, documenté comme retentable plus
  tard avec la même requête ;
- collision de payload : `409 invalid_idempotent_request` ;
- ACK : le même email ID est retourné pour la même clé et le même payload ;
- lookup : `GET /emails/:email_id`, donc seulement par référence déjà reçue ; aucune
  recherche officielle par clé d'idempotence n'a été trouvée ;
- après timeout ambigu : répéter exactement le même `POST` dans les 24 h pourrait rendre
  le même ID, mais le port Phase A `lookup(providerKey)` ne reçoit pas le payload et ne
  doit pas transformer une lecture en effet externe ;
- après 24 h : ni `NOT_FOUND` probant ni retry sûr. L'attempt reste `UNKNOWN`, avec
  intervention manuelle ou callback tardif, sans nouveau send.

**Gate bloquante :** obtenir un lookup read-only par clé ou faire valider une évolution
explicite du contrat Phase A qui conserve le payload de façon sûre pour une répétition
idempotente bornée. Le simple TTL de 24 h n'est pas une preuve d'absence de doublon.

#### Webhooks et domaines

La vérification officielle utilise le raw body et les headers `svix-id`,
`svix-timestamp`, `svix-signature`. Le futur endpoint devra :

- vérifier signature et tolérance d'âge avant parsing ;
- rejeter les timestamps hors fenêtre et conserver `svix-id` comme event ID ;
- résoudre le tenant par le mapping serveur de la référence/UUID externe vers le
  `providerKey` interne, jamais par une valeur tenant fournie librement ;
- accepter les replays sans réappliquer un événement ;
- mapper seulement les transitions monotones `ACCEPTED` → `DELIVERED` ou `BOUNCED` ;
- ne jamais journaliser raw body, adresse, contenu, secret ou signature.

Resend exige un domaine possédé et vérifié, recommande des sous-domaines séparés par usage,
et permet ensuite l'envoi depuis toute adresse du domaine. Le choix d'un sous-domaine par
commerçant améliore l'isolation de réputation mais augmente DNS, onboarding et coût ; il
reste à décider.

### 4.2 Brevo

#### Marketing et admission

Brevo distingue officiellement les Campaigns marketing du transactional SMTP/API.
`POST /v3/emailCampaigns` prend listes/segments et `scheduledAt`, puis
`POST /v3/emailCampaigns/:campaignId/sendNow` déclenche la campagne. Une campagne
programmée chez Brevo présente la même rupture d'admission au dernier instant qu'une
Broadcast Resend.

`POST /v3/smtp/email` est documenté comme transactionnel. Son emploi pour du marketing
unitaire ne doit pas être déduit de ses capacités techniques : une confirmation Brevo et
une décision produit sont requises.

#### Idempotence et réconciliation

- portée publique explicite : `POST /v3/smtp/email` avec un unique `to` ou avec
  `messageVersions` ; clé UUID dans `headers.idempotencyKey` ;
- TTL : 30 minutes ;
- doublon : `duplicate_parameter`, la requête dupliquée n'est pas retraitée ;
- concurrence : aucun contrat distinct trouvé pour deux requêtes simultanées ;
- ACK : un message ID pour le send unitaire, ou un message ID par version ;
- lookup : les logs transactionnels sont cherchables par `messageId`, email ou template,
  pas par clé d'idempotence ;
- après timeout ambigu ou après 30 minutes : aucun `NOT_FOUND` probant par clé, donc
  `UNKNOWN` et traitement manuel, sans second send.

Ce TTL court et l'absence de lookup par clé sont moins alignés avec le poller Phase A que
le contrat Resend. Le scénario privilégié pour un éventuel spike Brevo est donc un appel
unitaire par Membership avec son UUID externe stable. Il faut interdire tout batch couvrant
plusieurs Memberships si une réponse partielle empêche de prouver l'issue unitaire.

#### Webhooks, opt-out et domaines

Les événements Brevo contiennent notamment message ID, timestamps, adresse et header
custom ; les webhooks marketing incluent campagne, liste/segment et unsubscribe. Le
mécanisme de retry peut faire quatre nouvelles tentatives jusqu'à huit heures après la
précédente. Toutefois, Brevo documente que tout `4xx` sauf `429` et tout `5xx` arrêtent les
reprises et font abandonner l'événement. La page de sécurisation documente allowlist IP,
Basic, Bearer ou headers statiques, mais pas une signature cryptographique du raw body avec
timestamp.

Conséquences :

- secret sortant Brevo dédié, rotation et comparaison constante ;
- allowlist IP comme défense additionnelle, pas comme identité unique ;
- event ID composite stable à définir, car `id` est décrit comme l'ID du webhook et non
  nécessairement l'ID unique d'un événement ;
- fenêtre de replay fondée sur `ts_event` mais sans preuve cryptographique du timestamp ;
- corrélation obligatoire par message ID + header opaque, avec validation du tenant côté
  serveur ;
- ingestion minimale et durable **avant** traitement métier, puis réponse `2xx` seulement
  après validation et persistance ; aucune réponse `4xx`/`5xx` ne doit être utilisée comme
  mécanisme normal de backpressure puisque Brevo peut alors supprimer l'observation ;
- alerte sur silence webhook et réconciliation des événements manquants via les logs
  Brevo, sans conclure `NOT_FOUND` à partir de leur seule absence ;
- si Brevo ne fournit pas une signature de payload plus forte contractuellement, gate
  sécurité à arbitrer avant B1.

Brevo expose DKIM et DMARC dans l'état d'un domaine. SPF/custom MAIL FROM doit être validé
dans l'onboarding réel avant activation. Les événements unsubscribe doivent mettre à jour
la vérité Fideleo et bloquer immédiatement les admissions suivantes ; inversement, Fideleo
ne doit pas compter sur une liste distante comme source unique de consentement.

### 4.3 AWS SES

SES apporte des primitives multi-tenant solides : identités, configuration sets,
réputation et suppressions peuvent être associées à un Tenant régional. Les contact
lists/topics et `ListManagementOptions` fournissent un unsubscribe géré. Les événements
send/delivery/bounce/complaint/subscription peuvent être publiés vers SNS/EventBridge.

Son défaut principal pour FID-50 est rédhibitoire sans adaptation : `SendEmail` n'expose
pas de token d'idempotence client. AWS indique qu'en de rares occasions SES peut accepter
un email alors que l'appel retourne une erreur ; un retry peut alors produire un second
message avec un autre Message ID. Le Message ID n'est disponible qu'après ACK et SES
demande au client de conserver lui-même la corrélation.

Ainsi, tout timeout reste `UNKNOWN` indéfiniment sauf callback corrélable ou intervention
manuelle. SES ne peut pas être recommandé pour une reprise automatique. Son coût unitaire
bas ne compense pas ce risque ni la charge SNS/IAM/KMS/CloudWatch et l'exploitation par
région.

## 5. Clé interne et clé d'idempotence fournisseur

Les migrations 0047/0048 construisent actuellement la clé interne sous la forme
`email:<tenant_uuid>:<campaign_uuid>:<version>:<membership_uuid>`. Elle est stable et
unique, mais **ni opaque ni compatible UUID**. Le port la transmet à l'adaptateur comme
`providerKey` pour permettre la réconciliation interne ; un adaptateur B1 ne devra jamais
la copier telle quelle dans une clé d'idempotence, un header, un tag, une URL, une métrique
ou un log fournisseur.

Sans modifier les migrations historiques dans B0, le contrat B1 devra introduire une
projection durable :

1. générer une fois, avant le premier appel, un UUID aléatoire cryptographiquement sûr
   (UUIDv4) sans identifiant métier encodé ;
2. persister dans une nouvelle structure tenant-isolée la correspondance
   `(provider account, provider, internal providerKey) -> external UUID`, avant tout effet
   réseau ; la création concurrente doit utiliser une contrainte unique puis relire la
   valeur gagnante, jamais conserver deux UUID ;
3. réutiliser exactement cet UUID pour tous les retries autorisés et réconciliations de la
   même tentative, y compris après redémarrage ou rotation de secrets ;
4. imposer une unicité par compte fournisseur et interdire toute régénération si le mapping
   existe ;
5. exposer au fournisseur uniquement cet UUID externe. Resend accepte cette forme même si
   son format autorise aussi des chaînes ; Brevo exige un UUID ;
6. corréler ACK et callbacks par UUID externe et/ou référence fournisseur via la table de
   mapping, puis retrouver le tenant côté serveur ; ne jamais croire un tenant fourni
   librement dans le payload ;
7. après expiration du TTL fournisseur, conserver le mapping mais garder `UNKNOWN` tant
   qu'aucun lookup ou callback probant ne permet de conclure.

Le mapping est une donnée de contrôle sensible : accès worker minimal, RLS/fencing adaptés,
aucun export analytique et rétention au moins égale à celle des attempts et de leur
réconciliation. Les logs applicatifs utilisent un identifiant de trace non corrélable et
des codes normalisés ; ils n'incluent ni la clé interne, ni les UUID tenant/Membership, ni
l'UUID externe complet. Cette conception devra être réalisée par une nouvelle migration
B1 seulement après choix du fournisseur.

## 6. Contrat d'idempotence exigé pour B1

Le spike du candidat validé devra remplir et faire passer cette matrice :

| Cas | Résultat obligatoire |
| --- | --- |
| Deux appels concurrents, même clé et même payload | Un seul effet ; les deux résultats convergent vers la même référence |
| Même clé, payload différent | Erreur non retentable, aucun nouvel effet |
| Timeout avant lecture de l'ACK | Lookup read-only par clé, ou répétition idempotente explicitement autorisée avec payload immuable dans le TTL |
| Lookup pendant le TTL | `OBSERVED` ou `NOT_FOUND` documenté ; jamais `NOT_FOUND` déduit d'un timeout |
| Lookup après le TTL | `UNKNOWN` si le fournisseur ne garantit pas une recherche durable ; pas de nouveau send |
| Callback avant ACK | Corrélation par clé/référence opaque et convergence monotone |
| Callback tardif après `UNKNOWN` | Passage vers l'état observé sans libérer/reconsommer le quota |
| Callback manquant | Supervision et file manuelle ; aucun retry aveugle |

`NOT_FOUND` ne peut être renvoyé que si l'API du fournisseur garantit que la recherche
couvre l'unique namespace/compte/tenant et la période pertinente. Une réponse 404 par
email ID inconnu ne prouve rien si cet ID n'a jamais été reçu.

## 7. Opt-out, consentement et lifecycle

La vérité d'autorisation reste Fideleo : dernier consentement EMAIL par tenant et
Membership. Les listes/suppressions distantes sont des barrières supplémentaires.

Flux exigé :

1. Fideleo prépare le recipient sans exporter une liste durable inutile ;
2. juste avant l'appel, l'admission verrouille le lifecycle et recontrôle Customer et
   Membership `ACTIVE`, campagne/version/scope, consentement, quota et plage silencieuse ;
3. l'adaptateur résout adresse/contenu en mémoire et appelle le fournisseur ;
4. un unsubscribe fournisseur authentifié produit une décision de retrait côté Fideleo
   dans le bon tenant ;
5. toute fermeture/erasure bloque les admissions futures, même si le contact distant est
   encore présent ;
6. les suppressions bounce/complaint du fournisseur ne réaccordent jamais un consentement.

Les URLs de désabonnement doivent être opaques, à usage limité, sans tenant, Membership ou
email en clair. La portée — campagne, topic ou tout marketing du commerçant — doit être
choisie explicitement.

## 8. Quotas, planification et expéditeur

Les caps proposés dans le scope restent `1/jour` et `3/7 jours` par Membership et tenant,
toutes campagnes/automations marketing confondues, avec plage silencieuse `21:00–09:00`
locale. B0 ne les active pas : ils doivent être validés comme valeurs par défaut et rester
configurés par timezone IANA du tenant.

Le fournisseur applique en plus ses quotas de compte, rate limits et suppressions. Un 429
avant acceptation peut être retentable seulement selon son contrat ; un timeout reste
ambigu. La programmation demeure dans Fideleo. Aucun `scheduled_at` distant n'est utilisé
tant que l'annulation individuelle après retrait de consentement n'est pas prouvée.

Trois stratégies expéditeur restent ouvertes :

- sous-domaine vérifié par commerçant : meilleure identité et réputation isolée, onboarding
  DNS et coût supérieurs ;
- sous-domaines Fideleo dédiés par tenant : exploitation centralisée mais branding et
  responsabilité de réputation à cadrer ;
- domaine Fideleo partagé : simple, mais blast radius de réputation maximal ; déconseillé
  sans décision explicite.

Dans tous les cas : DKIM actif, SPF/custom MAIL FROM aligné si supporté, politique DMARC
progressive observée avant durcissement, `From` autorisé serveur-side et `Reply-To` séparé.

## 9. Protection des données et supervision

B0 ne conclut à aucune conformité juridique. Avant B1, DPA, sous-traitants, transferts,
résidence réelle par produit, délai d'effacement et assistance aux droits doivent être
revus par les responsables compétents pour les marchés ciblés.

Règles techniques minimales :

- secrets dans le gestionnaire de secrets, clés séparées par environnement et privilèges
  minimaux ;
- logs structurés avec trace non corrélable, référence fournisseur tronquée si nécessaire
  et code normalisé ; jamais `providerKey`, UUID tenant/Membership, UUID externe complet,
  adresse, contenu, token, signature ou raw webhook ;
- contenu distant et logs fournisseur conservés au minimum nécessaire ; politique
  Fideleo chiffrée et versionnée avant activation ;
- tracking open/click désactivé par défaut jusqu'à décision explicite ;
- métriques par tenant : admit/block/defer, unknown age, callbacks rejetés/dupliqués,
  bounces/complaints, quota, latence, coût estimé ;
- alertes sur `UNKNOWN` au-delà du TTL, signature invalide, silence webhook, hausse des
  plaintes et dépassement de budget ;
- runbook de révocation de clé, pause par tenant, désactivation globale et réconciliation
  manuelle.

## 10. Environnement de preuve avant B1

Sans compte, domaine, webhook public ni email réel, Codex peut ensuite écrire des tests de
contrat contre un serveur HTTP localhost : ACK, rejet, 429, timeout avant/après acceptation,
collision/concurrence de clé, callbacks dupliqués/désordonnés et secret invalide.

Un test fournisseur réel requerra une autorisation distincte. Il devra utiliser :

- un compte sandbox/test sans paiement implicite ;
- une clé non-production et un domaine explicitement approuvé ;
- uniquement des adresses contrôlées, aucune donnée client ;
- des quotas minimaux et aucun webhook public permanent ;
- une preuve de suppression des fixtures et secrets à la fin.

## 11. Gates de décision explicite

| Décision requise | Proposition à arbitrer | Statut B0 |
| --- | --- | --- |
| Fournisseur | Spike Resend en premier ; Brevo si résidence UE prioritaire ; SES si risque d'ambiguïté accepté | **NON DÉCIDÉ** |
| Mode marketing | Fan-out Fideleo + send unitaire autorisé pour le marketing ; aucune campagne distante programmée | **À CONFIRMER PAR LE FOURNISSEUR ET L'UTILISATEUR** |
| Domaine expéditeur | Sous-domaine par commerçant préféré, ou sous-domaine Fideleo par tenant | **NON DÉCIDÉ** |
| Opt-out | Retrait Fideleo par tenant + suppression fournisseur en défense ; portée topic/global à choisir | **NON DÉCIDÉ** |
| Quotas par défaut | Proposition scope : 1/jour et 3/7 jours par Membership/tenant | **NON DÉCIDÉ** |
| Heures/fuseau | Proposition scope : 21:00–09:00, timezone IANA du tenant | **NON DÉCIDÉ** |
| Conservation | Minimisation ; 30 jours Resend est une limite produit, pas une décision Fideleo | **NON DÉCIDÉ** |
| Environnement test | Localhost d'abord ; sandbox/domaine/adresses contrôlés seulement après autorisation | **NON DÉCIDÉ** |
| Coût | Budget mensuel, overage, domaines et services annexes à plafonner | **NON DÉCIDÉ** |
| Tracking | Désactivé par défaut | **NON DÉCIDÉ** |

Tant qu'une seule de ces gates structurantes reste ouverte, le provider runtime demeure
désactivé et aucun endpoint webhook public n'est créé.

## 12. Sources officielles consultées

Consultation effectuée le 2026-10-19 ; les limites commerciales doivent être revérifiées
au moment de la décision.

### Resend

- [Idempotency Keys — 2025-05-01](https://resend.com/changelog/idempotency-keys)
- [Documentation des clés d'idempotence](https://resend.com/docs/dashboard/emails/idempotency-keys)
- [Retrieve Sent Email](https://resend.com/docs/api-reference/emails/retrieve-email)
- [Create Broadcast](https://resend.com/docs/api-reference/broadcasts/create-broadcast)
- [Send Broadcast](https://resend.com/docs/api-reference/broadcasts/send-broadcast)
- [Verify Webhooks Requests](https://resend.com/docs/webhooks/verify-webhooks-requests)
- [Verified Domains](https://resend.com/docs/dashboard/domains/introduction)
- [Security et rétention](https://resend.com/security)
- [Pricing](https://resend.com/pricing)

### Brevo

- [Différences marketing/transactionnel](https://help.brevo.com/hc/en-us/articles/360021196220-What-are-the-differences-between-marketing-transactional-and-automation-emails)
- [Create an email campaign](https://developers.brevo.com/reference/create-email-campaign)
- [Send a campaign now](https://developers.brevo.com/reference/send-email-campaign-now)
- [Send a transactional email](https://developers.brevo.com/reference/send-transac-email)
- [Idempotency for batch emails](https://developers.brevo.com/docs/heterogenous-versions-batch-emails)
- [Transactional email lookup](https://developers.brevo.com/reference/get-transac-emails-list)
- [Transactional webhooks](https://developers.brevo.com/docs/transactional-webhooks)
- [Marketing webhooks](https://developers.brevo.com/docs/marketing-webhooks)
- [Secure webhook calls](https://developers.brevo.com/docs/secured-webhooks)
- [Webhook retry mechanism](https://developers.brevo.com/docs/retry-mechanism)
- [Domain authentication](https://developers.brevo.com/docs/domain-authentication-and-verification)
- [Data storage location](https://help.brevo.com/hc/en-us/articles/360001005510-Data-storage-location)
- [Pricing plans](https://help.brevo.com/hc/en-us/articles/208589409-About-Brevo-s-pricing-plans)

### AWS SES

- [SendEmail API](https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_SendEmail.html)
- [SES email sending process et ambiguïté](https://docs.aws.amazon.com/ses/latest/dg/send-email-concepts-process.html)
- [SES tenants](https://docs.aws.amazon.com/ses/latest/dg/tenants.html)
- [Subscription management](https://docs.aws.amazon.com/ses/latest/dg/sending-email-subscription-management.html)
- [Configuration sets et événements](https://docs.aws.amazon.com/ses/latest/dg/using-configuration-sets.html)
- [Notifications SES/SNS](https://docs.aws.amazon.com/ses/latest/dg/notification-contents.html)
- [Régions SES](https://docs.aws.amazon.com/ses/latest/dg/regions.html)
- [Pricing SES](https://aws.amazon.com/ses/pricing/)

## 13. Hors portée confirmé

B0 n'accepte pas ADR-009, n'implémente aucun adaptateur, n'active aucun provider, ne crée
ni compte, ni credential, ni domaine, ni webhook, n'envoie aucun email, ne déploie rien et
ne modifie ni Jira ni les migrations `0001` à `0048`.
