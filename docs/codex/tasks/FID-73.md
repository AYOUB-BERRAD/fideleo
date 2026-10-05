# FID-73 — Annuaire public et carte des commerces

> L’état de la branche source ci-dessous est historique. Pour la pile locale réunie, voir
> [l’intégration FID-49/FID-72](INTEGRATION-FID-49-FID-72.md).

## Sources, décision de reprise et base

- Jira : https://qliktable.atlassian.net/browse/FID-73 (To Do), parent FID-71. Dépendances FID-20, FID-24, FID-38 vérifiées Done et intégrées à main.
- FID-49 examiné en premier : composition/versions/preview possibles localement, livraison fournisseur distincte FID-50, mais gate moteur Campaign de FID-41 toujours fermé par ADR-009 proposé. Aucun changement de cet ADR ni faux succès sur les critères de démarrage ; revue indépendante confirme le blocage du ticket entier.
- Choix courants minimaux délégués par Mahir ; aucun fournisseur payant, contrat, transfert de PII ou envoi réel autorisé. FID-73 peut être livré sans service cartographique externe, géocodage ou publication réelle.
- Branche isolée `feature/FID-73-public-directory`, base `2c37e8f1d60f3f227968ec07cfd8b8c77c7d23e7`. Cette base conserve FID-47/48 et les correctifs 0039/0040 seulement locaux ; ne pas les présenter comme mergés. Main distant vérifié `527f5af`.
- ADR acceptés applicables : 001 monolithe, 002 séparation Customer/Membership, 005 RLS, 011 identité. Pas de changement de fournisseur ni fidélité commune ; aucune personnalisation inter-tenant FID-75.

## Contrat minimal retenu

- Publication désactivée par défaut, opt-in explicite du tenant ET de chaque store, administrée par Owner actif via les permissions existantes. Configuration versionnée et auditée, aucun élargissement de rôle.
- Champs explicitement publics : nom canonique enseigne/magasin, catégorie, ville, adresse et avantages saisis pour publication, coordonnées facultatives, horaires/fuseau canoniques et programme effectivement publié. Aucun Customer, Membership, Staff, activité, consentement ni règle privée dans la projection publique.
- Retrait évalué à chaque lecture sans cache : tenant/store suspendu, opt-in retiré ou absence de programme publié éligible => aucune fiche publique. Les adhésions existantes et le directory Customer FID-38 ne deviennent pas une surface anonyme.
- Hors horaires : réglage explicite ALWAYS (fiche avec état fermé) ou OPEN_ONLY (fiche absente), évalué au fuseau Store et avec les intervalles canoniques. Aucun horaire déduit de la position du visiteur.
- Recherche anonyme par ville/catégorie/nom ; proximité seulement après action et consentement navigateur, coordonnées en POST/body, ni URL ni stockage persistant. Refus/indisponibilité de localisation laisse la recherche manuelle utilisable.
- Carte géographique SVG des positions publiées, sans fond de carte ni service tiers ; projection et limites signalées. Liste accessible complète, navigation clavier, états vide/loading/erreur et indisponibilité cartographique. Aucun exemple présenté comme commerce réel.
- Deep link `fideleo://discover/{tenantId}` : relecture serveur de la publication, écran de confirmation d'adhésion après authentification si nécessaire ; aucune adhésion automatique. Les requêtes obsolètes après changement de session sont ignorées.

## Implémentation locale livrée

- Migration additive 0044 : trois tables FORCE RLS, aucune lecture brute app/worker, fonctions SECURITY DEFINER à search_path fixé et droits minimaux. Audit de métadonnées append-only atomique ; configuration sous CAS/version et verrou tenant. Les 43 migrations historiques sont inchangées.
- API anonyme POST `/public/directory/search`, GET `/public/directory/stores/{storeId}` ; Owner GET/PUT `/tenants/{tenantId}/directory`, PUT `/tenants/{tenantId}/directory/stores/{storeId}`. Contrat OpenAPI et client généré synchronisés.
- Business `/discover`, fiches `/discover/merchants/{tenantId}` et `/discover/stores/{storeId}` ; configuration `/directory-settings`. Exemptions AuthKit limitées aux routes/méthodes publiques exactes, aucune exemption Next-Action. Le proxy public ne transmet aucun bearer/cookie.
- Pagination keyset distance/UUID, curseur lié aux critères ; chaque page vérifie la publication courante et remplace la page affichée. Aucun ancien résultat présenté comme fraîchement vérifié. Détails et liste sans cache, bouton d'actualisation.
- Géolocalisation après action explicite, coordonnées seulement en mémoire et corps POST, effacées lors du retrait de permission navigateur. Filtres manuels utilisables après refus ; carte SVG géographique et liste accessible pour les mêmes résultats.
- Deep link : UUID normalisé, intention préservée pendant le callback AuthSession réservé, relecture avant confirmation, aucune adhésion automatique ; les réponses tardives ne changent pas la session suivante.

## Validation

- Node24.19.0, pnpm10.34.5, PostgreSQL18, Redis local, Chromium système. Séquence frozen install → `pnpm check` → `pnpm build` réussie.
- `pnpm check` : **1025 tests /154 fichiers**, secrets, architecture, OpenAPI/client reproductible, lint, types et format verts. Build : **12 tâches réussies**,9 en cache.
- Navigateur Business : **69 tests réussis**, dont7 FID-73 (recherche, refus/retrait de permission, carte/liste/clavier/mobile, pagination/retrait, états réseau et publication Owner).
- PostgreSQL/API : double opt-in/désactivation/suspensions, absence de programme applicable, horaires et offsets ISO/DST, pagination déterministe, consentement proximité, rôles/session/tenants, privilèges, concurrence CAS et audit rollback. Sessions Staff simulées par FakeSessionAuthenticator ; PostgreSQL et API réels.
- Migrations : fresh44, upgrade0043 avec données privées/fonctions/checksums préservés, rerun et statut sans pending. 0044 appliquée, donc immuable ; SHA256 `66fa8703e75010b84dd9dfdb7d06d6c09b938626aed5005c571e20efab1b0f64`.
- Revue ChatGPT indépendante : quatre défauts de parcours corrigés et couverts par régressions. Verdict final et SHA dans les preuves de livraison. Gemini/Antigravity indisponible, non utilisé.
- Preuves et handoff : `/workspace/fideleo-fid73-evidence-2026-10-05/`. Checkpoint antérieur conservé : `/workspace/fideleo-fid73-checkpoint-2026-10-05/`. Sauvegarde après déconnexion : `/workspace/fideleo-recovery-2026-10-05/`.

## Limites et reprise

- Carte de positions renseignées par Owner, sans fond de rues, géocodage, recherche d'adresse automatique ou itinéraire ; aucun fournisseur cartographique connecté. Les commerces sans coordonnées restent dans la liste et les filtres manuels.
- Retrait effectif à la prochaine lecture serveur ; une page déjà ouverte reste un état daté jusqu'à son actualisation/navigation. Aucun push temps réel n'est revendiqué.
- WorkOS réel et appareil mobile physique non validés. Le test production local vérifie des redirections vers AuthKit avec les placeholders documentés, sans authentification réelle ni requête navigateur externe.
- Aucun push, PR, merge, déploiement, modification Jira/Confluence ou publication externe. Jira n'est pas marqué Done. Base locale FID-47/48 et correctifs non mergés conservée ; FID-72 reste sur sa branche indépendante.
- À ce checkpoint FID-73, FID-49 restait bloqué par le gate Campaign/ADR-009. La décision ultérieure [FID-49 interne](../../adr-009-fid-49-internal.md) autorise seulement sa préparation interne ; le gate fournisseur reste proposé. FID-47 n'a pas été repris ici et FID-76/déploiements restent hors périmètre.
- Rollback fonctionnel : retirer l'opt-in tenant/store par Owner ; suspension masque aussi la publication. Pas de down migration destructive. Les sauvegardes locales seules ne garantissent pas la persistance après perte du workspace.
