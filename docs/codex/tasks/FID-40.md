# FID-40 — Poste d’opérations Business

## Périmètre livré

FID-40 assemble les briques Staff existantes en un poste magasin `/operations` : sélection du
tenant/magasin (B01), résolution du QR Customer (B03), visite Staff guidée (B04) et fulfillment par
nonce (B05). Le catalogue B10 reste séparé. Aucun POS, profil, paiement ou règle loyalty/reward
nouvelle n'est introduit.

## Contexte, sécurité et reprise

- `GET /v1/business/operation-contexts` dérive l'identité du bearer et expose uniquement les
  tenants, StaffMemberships et stores actifs accessibles. Les capacités sont dérivées de
  `permissionsForRole` (`qr.resolve`, `loyalty.earn`, `rewards.fulfill`).
- `0025_fid_40_business_operation_context.sql` fournit une projection cross-tenant étroite
  `SECURITY DEFINER`, qualifiée, sans `BYPASSRLS`, sans droit `PUBLIC`, exécutable seulement par
  `fideleo_app`.
- La préférence tenant/store est locale mais n'accorde aucun droit. Elle est intersectée avec la
  projection serveur au montage, à la visibilité et toutes les 30 secondes. Une révocation ou un
  retrait de scope supprime le contexte et masque immédiatement B03/B04/B05 ; chaque mutation
  conserve son contrôle PostgreSQL et sa vérification de session sensible.
- B04 conserve une intention immutable `{ operationKey, occurredAt }` : clé d'idempotence,
  `sourceRef` opaque et instant métier restent identiques après double submit ou réponse perdue.
  B05 conserve de même le nonce et la clé tant que le serveur n'a pas confirmé le succès. Les
  gains, soldes et états affichés viennent des réponses serveur.

## Caméra et confidentialité

La caméra démarre uniquement après action Staff, décode localement via `BarcodeDetector`, n'envoie
ni image ni frame et arrête tous les tracks après scan, annulation ou démontage. Permission refusée,
API absente ou caméra indisponible laissent toujours la saisie/copie du code opaque. C03 rend le
token serveur exact avec `react-native-qrcode-svg` et conserve le texte sélectionnable, l'échéance
et le renouvellement existants ; aucun identifiant Customer/Membership n'est encodé. Chaque session
de capture est générationnelle : une acquisition, un `play()` ou un décodage terminé après arrêt ne
peut ni conserver un track, ni publier un code, ni écraser la session suivante.

## Validation

- Tests Browser montés : contexte persistant, refus caméra + fallback, QR invalide générique,
  Membership requise/trouvée, double clic et retry B04 avec intention complète stable, session
  caméra obsolète, retry B05, révocation et retrait de scope sans reload : 10/10 réussis. Caméra et
  transport y sont simulés ; aucun appareil physique n'est revendiqué.
- Tests caméra déterministes : arrêt pendant `getUserMedia`, arrêt pendant `video.play` et résultat
  `BarcodeDetector.detect` tardif : 3/3 réussis, sans track orphelin ni callback QR obsolète. Tests
  du proxy Activity : 7/7, dont deux POST transmettant exactement les mêmes clé, instant, source,
  Membership et magasin.
- API/PostgreSQL : projection cashier/owner/marketing, isolation d'identité et révocation ; double
  requête Activity concurrente donnant une Activity et un CREDIT ; replay après réponse perdue avec
  `occurredAt` stable donnant une Activity, un CREDIT et aucun `IDEMPOTENCY_KEY_REUSED` ;
  non-régressions QR et fulfillment existantes. La suite Activity API ciblée a exécuté 12/12 tests.
- Migration : upgrade isolé `0024→0025`, base vierge `0001→0025`, second passage `applied=[]` et
  statut `pending=[]`.
- `pnpm install --frozen-lockfile`, `pnpm check` (104 fichiers, 652 tests) et `pnpm build` sont
  réussis sur une base PostgreSQL isolée. Le client OpenAPI est courant et reproductible. La CI du
  SHA livré est à relever après le push.

## Limites et handoff

Le scan navigateur dépend de `BarcodeDetector`; les navigateurs non compatibles utilisent le
fallback manuel sécurisé. Aucun test caméra physique n'est revendiqué. FID-41 et les sujets
profil/notifications restent hors périmètre.
