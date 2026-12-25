#!/bin/bash
# Exécuté une seule fois, à la création de la base : les deux rôles applicatifs, sans aucun droit
# d'administration (ils ne possèdent aucune table).
set -euo pipefail
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v app="$FIDELEO_APP_DB_PASSWORD" -v worker="$FIDELEO_WORKER_DB_PASSWORD" <<'SQL'
CREATE ROLE fideleo_app LOGIN PASSWORD :'app' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE ROLE fideleo_worker LOGIN PASSWORD :'worker' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
GRANT CONNECT ON DATABASE fideleo TO fideleo_app, fideleo_worker;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO fideleo_app, fideleo_worker;
SQL
