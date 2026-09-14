# Client TypeScript Fideleo

`@fideleo/api-client` expose un client `openapi-fetch` typé depuis le contrat canonique
`packages/contracts/openapi/v1.json`.

Après toute évolution compatible du contrat v1, régénérer puis versionner le fichier dérivé :

```bash
pnpm generate:api-client
```

Ne jamais modifier `src/generated/v1.ts` à la main. `pnpm check:api-client` régénère le fichier et
échoue si le résultat versionné est modifié ou non suivi. Une seconde génération sans modification
OpenAPI doit laisser le worktree inchangé.
