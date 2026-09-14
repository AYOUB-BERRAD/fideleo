# tenancy

Domaine pur. Implémentation selon backlog et ADR acceptés. Aucun import NestJS, PostgreSQL, Redis ou SDK fournisseur.
Les cas d’usage sont dans application ; les adaptateurs appartiennent à leurs modules côté API/worker.

## FID-19

Le tenant porte un statut `ACTIVE` ou `SUSPENDED`. `assertTenantOperational` est la politique pure à
réutiliser avant toute nouvelle opération exigeant un tenant actif. La marque est volontairement
bornée à `primaryColor`, `secondaryColor` optionnelle et `logoUrl` HTTPS optionnelle ; aucun contenu
libre n'est accepté dans ce JSONB.

FID-21 protège désormais les routes d'onboarding avec l'authentification et les permissions Staff et
attribue l'audit au membership Staff authentifié. Aucun faux utilisateur n'est créé par FID-19.
FID-22 ajoutera séparément le contexte transactionnel et les politiques RLS après acceptation de
l'ADR applicable.

## FID-20

Un magasin appartient toujours à un tenant et son code normalisé est unique dans cette portée. Les
cas d'usage de mutation verrouillent puis contrôlent le tenant avec `assertTenantOperational`; les
lectures et écritures du repository utilisent toujours le couple `tenantId` / `storeId`. La timezone
est un identifiant IANA validé par le runtime et les horaires définissent exactement sept jours, avec
au plus quatre intervalles ordonnés, non superposés et contenus dans une journée.

`brandOverride = null` signifie que le magasin hérite intégralement de la marque tenant. Un objet
constitue un remplacement complet, validé avec le même type strict que la marque tenant. La réponse
expose l'override, la configuration effective et sa source afin d'éviter toute ambiguïté.

FID-21 authentifie désormais l'acteur, attribue l'audit au membership Staff et interdit notamment la
modification de configuration au rôle caisse avant d'appeler le cas d'usage. FID-22 devra établir le
contexte transactionnel tenant et ajouter la RLS lorsque l'ADR proposé sera accepté ; le filtrage
composite applicatif reste obligatoire.

## FID-21

Le domaine définit les cinq rôles Staff, leurs permissions métier et leurs scopes magasins sans
dépendance à WorkOS. L'autorisation refuse les identités ou memberships révoqués, les permissions
absentes et les magasins hors scope. WorkOS fait foi uniquement pour l'identité et la session ; les
memberships, rôles et scopes relus à chaque commande restent sous l'autorité de PostgreSQL.
