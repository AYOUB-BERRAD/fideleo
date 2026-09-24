# FID-18 — Design system web et mobile

## Objectif et périmètre

- Livrer le socle UI partagé de US-005 sans refondre les applications ni introduire de logique
  métier.
- `@fideleo/design-tokens` expose couleurs sémantiques, spacing, radius, typographie web/native,
  dimensions de contrôle/touch target et élévation légère.
- `@fideleo/ui-web` et `@fideleo/ui-native` exposent `Button`, `TextField`, `FormField`,
  `Surface`/`Card`, `Feedback`, `LoadingState`, `EmptyState`, `ErrorState` et `ForbiddenState`.

## Décisions techniques

- Le stack React, React Native et Playwright déjà verrouillé est réutilisé; aucune bibliothèque UI,
  de thème ou de traduction supplémentaire n'est ajoutée.
- Les textes restent fournis par l'appelant et les couleurs sont nommées par rôle afin de préparer
  branding tenant, locales FR/arabe et éventuels thèmes futurs sans les implémenter ici.
- Le web utilise propriétés CSS logiques et focus inline visible. Le native utilise start/end,
  `direction`/`writingDirection`, touch targets de 48 px et ne désactive pas le scaling du texte.
- Le `FormField` native transmet un nom accessible cross-platform au contrôle enfant; `required`
  complète ce nom avec une annonce remplaçable via `requiredAnnouncement` pour la localisation.
- Les packages UI dépendent uniquement des tokens et de leurs peers de rendu; aucun import métier,
  database ou `apps/*`.

## Critères Jira et preuves

- Clavier/focus web : parcours Playwright au clavier, activation par Entrée, ordre de tabulation et
  outline visible sur Button et TextField.
- Mobile lisible : tests des cibles tactiles 48 px, rôles/états d'accessibilité et scaling non
  désactivé.
- RTL : saisie arabe web montée dans Chromium et TextField native rendu avec direction/alignement
  RTL et propriétés logiques.
- Conservation de saisie : tests web navigateur et native contrôlé, valeur inchangée après
  apparition d'une erreur annoncée.
- Loading, empty, error et forbidden sont couverts sur les deux plateformes.

## Validation

- Tests unitaires ciblés tokens/web/native : 3 fichiers, 12 tests réussis, dont association directe
  `FormField`/contrôle et annonce required avec label personnalisé, hint, disabled et RTL.
- `pnpm check` : réussi; 94 fichiers et 600 tests Vitest réussis, secrets, frontières
  d'architecture, contrats, lint, typecheck et format inclus.
- Playwright Chromium : 2 parcours réussis, preuve design system et non-régression B10.
- `pnpm install --frozen-lockfile` et `pnpm build` : réussis; build Turbo 12/12 tâches.

## Limites et handoff

- Pas de thème sombre, moteur multi-marques, catalogue d'icônes ni système i18n complet dans
  FID-18; les API sémantiques et la direction explicite sont les points d'extension.
- Pas de refonte C09/C10/B10. Les futurs tickets d'écran peuvent adopter progressivement ces
  primitives via les exports publics, avec leurs propres tests de parcours et de contraste.
- La preuve native est un rendu de composant React Native avec le stub de test du dépôt; aucune
  recette VoiceOver/TalkBack sur appareil ou simulateur n'est affirmée.
