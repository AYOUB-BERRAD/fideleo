# FID-86 — Demande d'avis Google neutre (lot A5)

## Goal

Rattraper Fidelix et Trohet sur les avis Google, sans leur faille : Fidelix offre un bonus contre
un avis, ce que Google interdit. Fideleo propose le lien d'avis à tous les clients après une
visite, sans contrepartie.

## Scope

- In scope : lien d'avis par magasin (`googleReviewUrl` du contrat `Store`), écran Business
  `/avis-google`, lien sur la carte Google Wallet (`linksModuleData`), remise en file des cartes
  quand le lien change, contrainte https en base.
- Explicitly out of scope : comptage des clics (lien de redirection mesuré, table et endpoint
  publics, avec ADR-009), envoi par WhatsApp ou e-mail (B1, B7), Apple Wallet (A1).

## Dependencies

- Jira : FID-86. Règle RG-13 (docs/02-scope.md), US-040.
- ADRs : ADR-014 + avenant §8 accepté par ayoub le 17/12.

## Durable decisions

- Le lien affiché est celui du magasin de la dernière Activity ACCEPTED du membre ; pas de visite,
  pas de lien. Magasin suspendu ou sans lien : pas de lien.
- Seuls les hôtes Google sont acceptés, en https, sans identifiants ni port, 500 caractères au plus.
- `linksModuleData` est toujours envoyé sur l'objet, même vide.

## Current state

- Migration 0057 : contrainte `store_google_review_url_check`, droit UPDATE de fideleo_app sur la
  colonne, déclencheur `wallet_card_sync_store_review_link_trigger`.
- Remaining : statistiques de clics ; reprise du lien dans l'adaptateur Passinstance (A1).

## Verification

- Tests : domaine (validation du lien, contenu de carte), adaptateur Google, intégration PostgreSQL
  (lien après visite, retrait, contrainte), e2e API des magasins, proxy Business.

## Risks / deferred work

- Un clic n'est pas un avis publié : l'écran ne promet rien de plus.
