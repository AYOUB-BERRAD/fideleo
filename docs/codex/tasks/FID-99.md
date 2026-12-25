# FID-99 — Recette complète et préparation de la mise en production

## Goal

Fideleo peut être installé chez un hébergeur sans défaut bloquant connu, avec sauvegarde,
restauration et mode d'emploi essayés.

## Scope

- Client : la même carte au rescan (ADR-014 §10), retrait de l'accord aux messages sur `/join`, pages
  `/confidentialite` et `/conditions`, pages d'erreur en français.
- Caisse : scan par caméra là où le navigateur n'a pas de lecteur de QR (iPhone, Firefox, Linux) avec
  `jsqr`, récompense annoncée au passage qui la débloque, cookie de caisse `Secure` derrière un proxy.
- Commerçant : écran `/horaires`, vocabulaire sans jargon, issue pour un compte sans commerce.
- « Niveaux et défis » : la simulation envoyait un corps JSON vide, refusé par l'API ; aucune
  version ne pouvait donc être publiée depuis l'écran. Corrigé.
- Une version de remplacement dont la prise d'effet est future est refusée (`PROGRAM_INVALID`) :
  publier retire l'ancienne aussitôt, et le commerce restait sans règle jusqu'à cette date.
- Serveur : un seul pool PostgreSQL par processus API (`DATABASE_POOL_MAX`), erreurs inattendues
  journalisées sans donnée client, connexions perdues sans arrêt du processus, en-têtes de sécurité,
  limite par adresse sur les formulaires publics, dépendances à jour.
- Exploitation : `infra/production/` et `docs/runbooks/MISE-EN-PRODUCTION.md` (ADR-012).

## Hors périmètre

- Déploiement réel, vrais WorkOS, Google Wallet, Passinstance et téléphones.
- Envoi d'e-mails de campagne (ADR-009), webhooks de logiciels de caisse exposés à Internet.
- Base PostgreSQL managée : la chaîne de migrations demande un superutilisateur.

## Dependencies

- Jira : FID-99. ADR-014 §10 et ADR-012 (pilotes) : acceptés par ayoub le 25 décembre 2026.
- Migration `0062` (deux fonctions SQL, aucune table). `rewardReady` est un champ facultatif ajouté à
  la réponse d'un passage.

## Verification

- `pnpm check`, tests navigateur, parcours complet dans Chromium avec doubles locaux des services.
- Images construites et démarrées avec Compose, sauvegarde puis restauration dans une nouvelle base
  au contenu identique, bascule de la base, `/status` à 200.
- Charge, API et base sur la même machine : 150 appels simultanés sans erreur, 21 connexions au plus,
  solde final égal au nombre de passages acceptés.
