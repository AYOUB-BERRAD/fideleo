# 06 — Security et protection des données

## Modèle de menace et contrôles
| Menace | Contrôle requis | Preuve de recette |
|---|---|---|
| Accès horizontal tenant B depuis A | Autorisation serveur, tenant_context et RLS, FK composites | Lecture/écriture/export/worker/QR croisés refusés |
| Usurpation d’un rôle Business | Claims validés, rôle actif relu aux commandes sensibles | Révocation effective et tests de portée magasin |
| Replay QR / webhook | Token court opaque, expiration, one-time context et signature | Rejeu refusé ou réponse idempotente sans nouveau gain |
| Double dépense / stock négatif | Transactions et verrous, unicité source | Deux appels concurrents : un effet maximum |
| Vol de session | OIDC proposé, PKCE mobile, cookies HttpOnly web, rotation/révocation | Logout, expiration, CSRF et contrôle d’audience |
| Injection / upload malveillant | Validation whitelist, SQL paramétré, limites taille/type, scan | Corps inconnus rejetés ; aucun contenu exécuté |
| Fuite via IA | Données agrégées autorisées, outils allowlist, pas de SQL libre | Prompt hostile incapable de lire autre tenant ou publier |
| Fuite export / logs | Minimisation, URLs signées courtes, droits recontrôlés | Export expiré inaccessible, PII absente des logs |

## Autorisation proposée
| Rôle | Portée | Capacités |
|---|---|---|
| Customer | Soi-même | QR, memberships, historique, droits et consentements |
| Owner | Tenant | Paramètres, magasins, staff, programme, audit, validations |
| Manager | Magasins attribués ou tenant explicite | Opérations fidélité, ajustements motivés, rewards, CRM autorisé |
| Cashier | Magasins attribués | Scan, visite et redemption ; profil minimal |
| Marketing | Tenant, magasins autorisés | Segments, campagnes, automations, Copilot ; aucun ajustement ledger |
| Analyst | Périmètre attribué | Analytics agrégées ; export nominatif interdit par défaut |
| Support plateforme | Accès exceptionnel temporaire | Motif, approbation, durée bornée et audit ; pas de bypass permanent |

Permissions nommées : qr.resolve, loyalty.earn, loyalty.adjust, rewards.fulfill, programs.publish,
campaigns.approve, campaigns.send, customers.read, customers.export, memberships.read,
memberships.manage, staff.manage. Le profil Membership minimal est lisible par Owner/Manager/Cashier;
seuls Owner/Manager administrent la suspension. Tester les actions et les champs, pas seulement les pages.
Identité acceptée par ADR-011 : WorkOS AuthKit, Authorization Code + PKCE mobile/public et session
web serveur. MFA requis pour Owner/support. WorkOS fait foi pour l'identité et les sessions ; les
memberships, rôles, permissions et scopes magasins restent relus dans PostgreSQL. Aucun claim de rôle
WorkOS n'accorde directement une permission métier Fideleo.

FID-32 applique une exception stricte à toute capacité Owner générale : `loyalty.adjust` appartient
uniquement à `MANAGER`. OWNER, CASHIER, MARKETING et ANALYST sont refusés. Le magasin n’est jamais
fourni par le body : il est relu depuis l’Activity historique, puis vérifié dans le scope du Manager.
La suspension ultérieure de la Membership Customer ou du magasin source n’empêche pas la correction
comptable, dès lors que le Manager courant et son scope restent actifs.

## Défense PostgreSQL
Toutes les tables tenant-owned portent tenant_id NOT NULL. Le rôle applicatif n’est ni propriétaire, ni superuser, ni BYPASSRLS ; rôle de migration séparé. ENABLE et FORCE ROW LEVEL SECURITY, USING et WITH CHECK selon le tenant authentifié. `set_config('app.tenant_id', value, true)` est posé dans chaque transaction, jamais un SET de session qui fuit dans le pool.
La table `membership` ajoute exclusivement un second principal transaction-local
`app.customer_id`. Une lecture Customer cross-tenant ne pose que ce contexte; un join pose Customer
et tenant; une opération Business ne pose que le tenant. Les autres politiques RLS ne consultent
jamais le contexte Customer.
`consent_decision` reprend cette double perspective avec une policy Customer limitée par une
Membership appartenant au Customer courant et une policy tenant active uniquement en l'absence de
principal Customer. Sa FK composite `(tenant_id,membership_id)` interdit toute association croisée.
Le rôle runtime peut seulement `SELECT` et `INSERT`; `UPDATE`, `DELETE` et `TRUNCATE` sont révoqués.
L'API d'écriture est Customer-only et fixe elle-même source, texte et horodatage.
RLS ne remplace pas les contrôles rôle/magasin et identité ; les tables globales sont accessibles via ports dédiés. FK composites (tenant_id,id) empêchent les liens croisés ; erreurs d’unicité normalisées pour éviter l’énumération. PostgreSQL documente les exceptions propriétaires/superusers et les contrôles de FK : [Row Security Policies](https://www.postgresql.org/docs/current/ddl-rowsecurity.html).
REVOKE UPDATE/DELETE/TRUNCATE sur ledger pour le rôle applicatif ; trigger de refus en défense additionnelle et procédures d’écriture contrôlées. Cela protège les usages applicatifs, pas d’un administrateur DB malveillant ; sauvegardes, séparation des rôles et audit couvrent cette limite.

`reward_grant` reprend la double dimension Customer/tenant avec FK composites. Le rôle runtime ne
dispose d'aucun droit table direct; l'écriture interne refuse tout contexte Customer et vérifie le
tenant, la Membership ACTIVE, la Reward ACTIVE et la RewardVersion publiée demandée. La lecture C10
est une fonction étroite qui prouve la propriété de la Membership avant d'accéder à la version
historique du grant; elle ne rend aucune autre RewardVersion RETIRED ou DRAFT lisible. Les replays
passent les mêmes contrôles de contexte et l'événement n'expose aucune PII ni référence source.

## QR et antifraude
Le token V1 utilise 24 octets CSPRNG (192 bits) encodés en base64url sans padding, soit 32 caractères
opaques, sans identifiant ni payload JSON. Seul SHA-256(token UTF-8) est persisté. Le token expire à
60 secondes côté serveur ; l'égalité à `expires_at` est invalide. Une nouvelle émission révoque les
tokens encore actifs du Customer. Une résolution Business réussie consomme le token une seule fois
par `UPDATE` conditionnel atomique ; inconnu, expiré, révoqué et consommé produisent la même erreur
`QR_TOKEN_INVALID`.

La consommation et l'insertion du contexte sont dans la même transaction PostgreSQL. Le contexte
tenant-owned expire après trois minutes, porte des FK composites vers store, staff membership et
Membership éventuelle, et utilise ENABLE+FORCE RLS. Le rôle runtime n'a aucun droit direct sur
`customer_qr_token`; trois fonctions SQL étroites couvrent émission, révocation et consommation.
`qr.resolve` appartient uniquement à Owner, Manager et Cashier, avec scope store revalidé et store
ACTIVE. Le scan n'est jamais un ordre de crédit, de visite, de reward ou de modification Membership.
Hors réseau : QR non garanti utilisable, aucun crédit confirmé offline.

## Cycle des données
Inventaire par champ : finalité, sensibilité, scope et durée. Coordonnées chiffrées au repos, index de recherche par HMAC normalisé avec rotation, secrets en coffre serveur. Exports asynchrones bornés et journalisés. Historique de consentement append-only avec texte/version et source de collecte ; retrait effectif avant tout nouvel envoi marketing.
Proposition de rétention technique : logs 30 jours, payloads POS bruts 30 jours, exports 24h, idempotence HTTP 7 jours, déduplication des sources aussi longtemps que l’historique concerné. Durées de conservation métier et localisation à valider avant production selon marchés et contrats ; aucune conformité juridique déjà acquise n’est revendiquée.
FID-27 revalide côté serveur la session WorkOS active et la correspondance provider/subject avant
export, fermeture ou effacement. L'intégration actuelle n'offre pas de preuve de ré-authentification
récente/step-up Customer : aucune MFA fictive ni confirmation booléenne n'est revendiquée. La
fermeture révoque la session courante; l'effacement appelle `deleteUser` WorkOS après l'événement
`REQUESTED`, puis désidentifie PostgreSQL. L'absence WorkOS est idempotente; une panne fournisseur
laisse la PII en base, mais le Customer déjà CLOSED et les QR/grants révoqués pour permettre un retry.

L'export est généré à la demande sans blob persistant. Son URL contient seulement un UUID opaque,
reste inutilisable sans le bearer correspondant, expire après dix minutes et est refusée exactement
à `expiresAt`, après fermeture ou après effacement. Les lectures et la validation du grant partagent
une transaction verrouillée, empêchant un téléchargement de PII anciennes après validation de
l'effacement.

L'effacement est une purge/désidentification irréversible des PII applicatives avec conservation
minimale des références et historiques nécessaires; ce n'est pas une suppression totale des
données. Le JSONL externe `schemaVersion/customerId/erasedAt` doit être stocké ou répliqué en
exploitation séparément de la sauvegarde restaurable, puis rejoué après restauration. FID-27 fournit
les commandes d'export/replay, pas une plateforme de backup ni un stockage objet. Les futurs ledgers
porteront l'identifiant opaque sans PII; aucun ledger n'existe encore.

FID-55 ne crée aucune surface réseau ni authentification machine : son simulateur appelle seulement
le port contractuel en mémoire avec des références fictives et sans PII. Signature sur octets bruts,
secret rotatif, limites de taille, inbox et déduplication durable restent obligatoires avant toute
exposition webhook dans FID-56. Une référence membre externe ne suffit jamais à autoriser ou lier
une Membership; cette vérification appartient au mapping FID-57.

FID-56 expose la seule route POS machine V1 avec un HMAC-SHA256 provider-neutral. Le message signé
est `ASCII(unixSeconds) + "." + rawBody`; le digest hex est comparé constant-time et le timestamp
doit rester dans une fenêtre inclusive de ±300 secondes par défaut. `@PublicRoute` exempte seulement
le bearer WorkOS : la signature reste obligatoire. Connexion inconnue/suspendue, tenant suspendu ou
HMAC invalide partagent `POS_WEBHOOK_UNAUTHORIZED`, sans inbox ni détail d'énumération.

PostgreSQL ne stocke que des références de secrets; le resolver serveur exige du base64 canonique
décodant 32 à 128 octets. Le secret secondaire est accepté seulement avant
`secondary_secret_valid_until`. La limite porte sur la longueur réelle du raw body (64 KiB par
défaut) et le quota PostgreSQL (120/minute/connexion par défaut) est consommé après authentification.
La fonction `SECURITY DEFINER` du quota élimine alors uniquement les buckets terminés du
tenant/connexion courant; le rôle applicatif ne reçoit aucun droit `DELETE` direct.
Ni raw body, ni HMAC, ni secret/ref secrète ne figurent dans les réponses ou logs.

Le worker FID-57 réclame les inbox via une fonction bornée réservée à `fideleo_worker`, sans
`SELECT` global brut, puis produit les effets via le pool runtime et le contexte tenant. B22 exige
`tenant.manage` et une session active sur mutation. Aucun contrat de mapping n'accepte email,
téléphone, nom ou Customer global, et aucune projection ne retourne de référence secrète POS.

FID-74 exige une Membership Staff `OWNER` active et `tenant.manage`; les mutations revalident la
session sensible. Le brouillon serveur et ses ressources sont toujours tenant-scoped. `ETag` et
`If-Match` empêchent l'écrasement silencieux entre appareils. La publication finale requiert une
confirmation explicite et revalide Owner, tenant, Store, Program et Reward; une readiness passée ne
confère jamais un droit durable. Les fonctions SQL sont étroites, `SECURITY DEFINER` avec
`search_path=pg_catalog`, privées de `PUBLIC`, et le rôle applicatif ne reçoit aucun CRUD sur la
table d'orchestration.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3342338
