# Images de production de Fideleo (FID-99). Construire depuis la racine du dépôt :
#   docker compose --env-file infra/production/.env -f infra/production/compose.yaml build
FROM node:24.19.0-bookworm-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH TURBO_TELEMETRY_DISABLED=1 NEXT_TELEMETRY_DISABLED=1
RUN npm install --global pnpm@10.34.5
WORKDIR /src
COPY . .
RUN pnpm install --frozen-lockfile --filter "@fideleo/api..." --filter "@fideleo/worker..." --filter "@fideleo/business..."

FROM build AS server-build
RUN pnpm --filter "@fideleo/api..." --filter "@fideleo/worker..." build
# Réinstallation sans les outils de développement, aux versions exactes du lockfile.
RUN find . -name node_modules -type d -prune -exec rm -rf {} + \
  && pnpm install --frozen-lockfile --prod --ignore-scripts --filter "@fideleo/api..." --filter "@fideleo/worker..."

FROM build AS web-build
# Valeurs publiques, inscrites dans les pages à la compilation.
ARG FIDELEO_PUBLIC_ORIGIN
ARG NEXT_PUBLIC_WORKOS_REDIRECT_URI
ENV FIDELEO_PUBLIC_ORIGIN=$FIDELEO_PUBLIC_ORIGIN \
  NEXT_PUBLIC_WORKOS_REDIRECT_URI=$NEXT_PUBLIC_WORKOS_REDIRECT_URI \
  FIDELEO_STANDALONE=1
RUN pnpm --filter "@fideleo/business^..." build && pnpm --filter @fideleo/business build

# API, worker et migrations : même image, commandes différentes.
FROM node:24.19.0-bookworm-slim AS server
ENV NODE_ENV=production
COPY --from=server-build /src/package.json /srv/
COPY --from=server-build /src/node_modules /srv/node_modules
COPY --from=server-build /src/packages /srv/packages
COPY --from=server-build /src/apps/api /srv/apps/api
COPY --from=server-build /src/apps/worker /srv/apps/worker
USER node
WORKDIR /srv/apps/api
CMD ["node", "dist/main.js"]

FROM node:24.19.0-bookworm-slim AS web
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000 NEXT_TELEMETRY_DISABLED=1
COPY --from=web-build --chown=node:node /src/apps/business/.next/standalone /srv
COPY --from=web-build --chown=node:node /src/apps/business/.next/static /srv/apps/business/.next/static
COPY --from=web-build --chown=node:node /src/apps/business/public /srv/apps/business/public
USER node
WORKDIR /srv/apps/business
CMD ["node", "server.js"]
