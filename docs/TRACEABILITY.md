# Traçabilité Fideleo V1

| Fonction | Stories / Tasks | Spécification |
|---|---|---|
| Customer global et QR | US-010, US-013 | [Référence](https://qliktable.atlassian.net/wiki/spaces/FID/pages/3407899) |
| Membership séparée par commerçant | US-011, US-012 | [Référence](https://qliktable.atlassian.net/wiki/spaces/FID/pages/3407899) |
| Multi-tenant et multi-store | US-006, US-007, US-008, US-009 | [Référence](https://qliktable.atlassian.net/wiki/spaces/FID/pages/3342338) |
| Points / visites et ledger | US-015, US-016, US-017, US-018, US-019, US-020 | [Référence](https://qliktable.atlassian.net/wiki/spaces/FID/pages/3407873) |
| Rewards | US-021, US-022, US-023, US-024 | [Référence](https://qliktable.atlassian.net/wiki/spaces/FID/pages/3375137) |
| Tiers | US-029, FID-42 | [Référence](https://qliktable.atlassian.net/wiki/spaces/FID/pages/3407873) |
| Challenges | US-030 | [Référence](https://qliktable.atlassian.net/wiki/spaces/FID/pages/3407873) |
| Streaks | US-031 | [Référence](https://qliktable.atlassian.net/wiki/spaces/FID/pages/3407873) |
| Campagnes | US-036, US-037, US-041 | [Référence](https://qliktable.atlassian.net/wiki/spaces/FID/pages/3407873) |
| Automations | US-038, US-039 | [Référence](https://qliktable.atlassian.net/wiki/spaces/FID/pages/3407885) |
| Avis Google | US-040 | [Référence](https://qliktable.atlassian.net/wiki/spaces/FID/pages/3407873) |
| Customer 360 | US-033, US-035 | [Référence](https://qliktable.atlassian.net/wiki/spaces/FID/pages/3407899) |
| Segments | US-034 | [Référence](https://qliktable.atlassian.net/wiki/spaces/FID/pages/3244051) |
| Churn scoring | US-047 | [Référence](https://qliktable.atlassian.net/wiki/spaces/FID/pages/3407899) |
| AI Copilot | US-049, US-050, US-051 | [Référence](https://qliktable.atlassian.net/wiki/spaces/FID/pages/3342338) |
| Analytics | US-046, US-048 | [Référence](https://qliktable.atlassian.net/wiki/spaces/FID/pages/3375105) |
| POS | US-042, US-043, US-044, US-045 | [Référence](https://qliktable.atlassian.net/wiki/spaces/FID/pages/3244051) |
| Client / Business UX | US-025, US-026, US-027, US-028, US-032 | [Référence](https://qliktable.atlassian.net/wiki/spaces/FID/pages/3407909) |
| Qualité et exploitation | US-052, US-053, US-054, US-055, US-056 | [Référence](https://qliktable.atlassian.net/wiki/spaces/FID/pages/3407885) |

FID-42 matérialise US-029 par les migrations `0030_fid_42_loyalty_tiers.sql`,
`0031_fid_42_review_fixes.sql` et `0032_fid_42_second_review_fixes.sql`, les API Business de configuration/lecture, la projection tier
additive de l'API Customer fidélité et le poller borné de sortie de fenêtre. FID-43, FID-44 et les
vues/simulations complètes FID-45 restent non implémentées.
