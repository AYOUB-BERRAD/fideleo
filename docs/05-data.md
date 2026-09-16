# 05 — Data Model et ERD complet

## Modèle logique V1
67 tables couvrent identité, tenants, fidélité, rewards, engagement, communication, POS, plateforme et intelligence. Le modèle est proposé pour migration SQL lors du lot L0/L1 ; aucun schéma n’a été déployé.
PK UUID sur id ; timestamps timestamptz ; unités bigint ; JSONB seulement pour payloads/règles à schéma contrôlé. Nullable est indiqué explicitement dans le dictionnaire. Toutes les relations tenant-owned utilisent des FK composites (tenant_id, foreign_id) vers UNIQUE(tenant_id,id), même si l’ERD affiche l’identifiant métier pour lisibilité. Les références globales Customer/Staff et les tables techniques font exception documentée.
Les cardinalités dessinées représentent la FK ; les contraintes UNIQUE du dictionnaire resserrent les relations 1:1 et 0:1. Les index partiels et les contraintes transactionnelles complètent l’ERD. Le fichier Mermaid complet et data-model.json sont inclus dans le dossier de préparation ; les sous-pages présentent le modèle par domaine sans supprimer les références externes.

## Intégrité additionnelle obligatoire
Tenant cohérent sur chaque FK ; account et grant d’une redemption appartiennent à la même membership ; reward et stock correspondent à sa version ; retour et entrée compensée appartiennent au même compte et à la même activité. Empêcher la modification du tenant_id d’une ressource existante.
Débits utilisateur et réservations validés sous verrou de compte ; locks toujours dans l’ordre compte → lots → stock → redemption ; retries bornés des deadlocks. Sommes d’allocations <= gain disponible ; quantité des retours <= quantité qualifiante d’origine. Les réservations périmées sont traitées dans la même transaction avant nouveau calcul.
Toutes les opérations de compensation créent de nouvelles lignes ; ne pas réécrire les allocations déjà consommées. Les colonnes de projection et d’état opérationnel peuvent changer avec version/locks ; ce droit ne s’étend pas au ledger.
Index à prévoir : (tenant_id,membership_id,occurred_at,id), (tenant_id,account_id,recorded_at,id), inbox par statut/date, outbox delivery par due date, stock/reward, consentements par membre/canal/date, coordonnées par HMAC. Pas d’indexation globale du CRM.
Les références polymorphes source_ref, actor_ref et result_ref sont vérifiées par les ports d’application, pas déclarées comme de fausses FK SQL. Les tables techniques à tenant nullable ont des rôles SQL distincts et aucune lecture brute exposée aux clients.

## Invariants de calcul
Solde ledger = somme(quantity). Disponible = max(0, solde − holds actifs). Les lots portent seulement les gains initiaux ; le restant est dérivé des allocations de débits et des holds. Une dette créée par retour doit être absorbée dans le calcul global avant toute nouvelle réservation, même si un lot semble disponible individuellement.
Les expirations produisent une écriture à source_key stable par lot/période et respectent les unités réservées. Les projections Customer 360 ne font jamais autorité pour débiter.

## FID-27 — droits Customer

`customer_export_grant` est une table globale sans `tenant_id` qui conserve uniquement l'UUID du
Customer, l'émission, l'expiration à dix minutes et les jalons de révocation/téléchargement. Aucun
payload exporté n'est persisté : le téléchargement relit sous une même transaction le Customer, ses
Memberships cross-tenant et leurs décisions de consentement.

`customer_erasure_journal` est global et append-only pour le runtime. Chaque effacement version 1 a
au plus un événement `REQUESTED` et un événement `APPLIED`, composés d'UUID opaques et de dates, sans
email, provider subject, tenant ni liste de Memberships. L'effacement ne supprime pas `customer` : il
conserve `id`, force `CLOSED` et remplace l'identité par `erased`, `erased:<uuid>` et
`erased+<uuid>@example.invalid`. Les FK Membership, Consent et QR restent donc cohérentes.

## FID-28 — programmes versionnés

La migration `0011_fid_28_versioned_programs.sql` crée `loyalty_program`, `program_version` et
`earning_rule`. Les trois tables sont tenant-owned, possèdent `UNIQUE(tenant_id,id)`, des FKs
composites tenant-safe, RLS `ENABLE` + `FORCE`, et une policy Business qui exige à la fois
`fideleo_current_customer_id() IS NULL` et le tenant transactionnel attendu.

Un index partiel garantit un seul programme ACTIVE par tenant; un autre garantit une seule version
PUBLISHED par programme. Les triggers PostgreSQL interdisent la mutation/suppression des versions et
règles PUBLISHED/RETIRED; le rôle runtime ne peut tronquer aucune de ces tables. La seule mutation
historique autorisée est `PUBLISHED -> RETIRED` pendant la transaction qui publie son successeur.
`expires_after_days` reste nullable et inutilisé (`NULL`) dans FID-28.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3375137
