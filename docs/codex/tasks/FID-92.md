# FID-92 — Affiche QR imprimable par magasin (lot B3, première partie)

## Goal

Donner au commerçant, à tout moment, l'affiche du comptoir de chaque magasin, pour que ses
clients scannent et ajoutent leur carte sans appli.

## Scope

- `/affiches` : magasins visibles par le membre du personnel, avec un avertissement si le magasin
  n'est pas publié dans l'annuaire (le QR mènerait à une page introuvable).
- `/affiches/{storeId}` : affiche A4 à imprimer ou enregistrer en PDF, QR vers `/join/{storeId}`,
  textes en français et en arabe, avantage publié.
- Hors périmètre : plaque NFC (suite de B3, choix d'un imprimeur), suivi des scans.

## Dependencies

- Jira : FID-92. Plan du 16/12, lot B3. Aucun ADR : ni endpoint ni table, lecture des contextes du
  personnel (`GET /business/operation-contexts`) et de l'annuaire public existants.

## Textes arabes à relire

- « Scanne, c'est ta carte fidélité » : امسح الرمز لتحصل على بطاقة الوفاء
- « Sur ton téléphone, sans appli » : على هاتفك، بدون تطبيق

## Verification

- Tests : lecture des contextes et de l'annuaire, origine des liens, routes protégées, composant
  navigateur (affiche bilingue, avertissement de publication).
