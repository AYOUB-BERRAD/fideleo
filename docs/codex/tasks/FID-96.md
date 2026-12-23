# FID-96 — Annuaire public : retour visible après enregistrement

## Goal

Que le propriétaire sache toujours si la publication de son magasin a été enregistrée.

## Scope

- Le résultat (succès ou erreur) s'affiche à côté du bouton utilisé, plus en haut de page.
- Les champs obligatoires vides sont nommés dans le message.
- Après la fiche, le message prévient si l'enseigne ou le magasin n'est pas encore autorisé.
- Fiche du magasin sur une seule colonne.
- Page `/join/{storeId}` : « service indisponible » quand l'API est arrêtée ou trop lente, au lieu d'une
  erreur serveur.
- Affiche et page `/join` : interligne du titre agrandi, les accents ne touchent plus la ligne du dessus.
- Hors périmètre : fusion des deux autorisations (enseigne et magasin).

## Dependencies

- Jira : FID-96. Aucun ADR : ni endpoint API, ni table.

## Verification

- Composant navigateur de l'annuaire : champs manquants, message visible à l'écran, conflit, retrait.
