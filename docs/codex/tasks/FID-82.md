# FID-82 — Espace Business aux couleurs Essaouira

## Goal

Repasser tout l'espace Business (`apps/business`) au kit Essaouira validé par ayoub le 10 décembre
2026, avant la console superadmin (décision ayoub du 16 décembre 2026).

## Scope

- In scope : jetons `@fideleo/design-tokens` (couleurs), `globals.css` (menu, en-têtes, accueil,
  cartes, formulaires, boutons, badges), marque du menu, polices Anton / Inter / Caveat chargées par
  le shell, couleur de marque par défaut de l'onboarding (`#00838F`, comme l'inscription FID-81).
- Explicitly out of scope : nouveaux contenus du tableau de bord (KPI, graphiques), textes des
  pages, site public `/fideleo` et annuaire `/discover` (styles propres), appli mobile client (elle
  hérite seulement des jetons).

## Dependencies

- Jira : FID-82. ADR : aucun (choix visuel, pas de décision structurante).
- Référence : planche « Fideleo — écrans Essaouira », artboard « Tableau de bord commerçant ».

## Durable decisions

- Palette : turquoise `#00838F` (action, entrée active), encre `#04191B` (texte, menu, boutons
  principaux), crème `#F2F7F4` (fond), jaune `#FFD84D` en accent seulement, jamais en texte sur clair.
- Titres en Anton capitales, étiquettes en Caveat sur pastille encre, texte en Inter.

## Current state

- Thème appliqué par les jetons et `globals.css` : toutes les pages du shell en héritent.

## Verification

- Captures locales (1440 px et 390 px) de l'accueil et de la page Caisses.
- `pnpm check` et `pnpm build` avant la PR ; CI de la PR.

## Risks / deferred work

- Les pages à styles en ligne suivent les jetons ; un écran qui code une couleur en dur reste à
  repérer lors des tests d'ayoub.
