# integrations

Domaine pur. Aucun import NestJS, PostgreSQL, Redis ou SDK fournisseur. Les cas d’usage sont dans
application ; les adaptateurs appartiennent à leurs modules côté API/worker.

FID-55 définit uniquement les observations provider-neutral `SaleObserved`, `VisitObserved` et
`SaleReversed`. Elles transportent des références externes opaques et ne constituent ni des
événements métier/outbox Fideleo, ni des ordres d'encaissement. Transport signé et inbox relèvent de
FID-56, mapping et rapprochement de FID-57, adaptateur fournisseur réel de FID-58.
