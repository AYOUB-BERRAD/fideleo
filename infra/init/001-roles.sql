-- Development-only credential; the runtime role owns no tables.
CREATE ROLE fideleo_app LOGIN PASSWORD 'local_dev_only' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE ROLE fideleo_worker LOGIN PASSWORD 'local_worker_only' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
GRANT CONNECT ON DATABASE fideleo TO fideleo_app;
GRANT CONNECT ON DATABASE fideleo TO fideleo_worker;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO fideleo_app;
GRANT USAGE ON SCHEMA public TO fideleo_worker;
-- Explicit grants/policies are added by each future migration, never blanket grants.
