#!/usr/bin/env bash
# Runs once, on first start of an empty data volume (docker-entrypoint-initdb.d).
# Creates the two application roles that make row-level security meaningful:
#   chatbot_owner : owns the schema, runs migrations.
#   chatbot_app   : runtime role. Not the table owner and no BYPASSRLS, so RLS policies always apply.
# See docs/adr/0003-tenancy-with-row-level-security.md
set -euo pipefail

psql -v ON_ERROR_STOP=1 \
  -v owner_password="$OWNER_DB_PASSWORD" \
  -v app_password="$APP_DB_PASSWORD" \
  --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'EOSQL'
CREATE ROLE chatbot_owner LOGIN PASSWORD :'owner_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;

CREATE ROLE chatbot_app LOGIN PASSWORD :'app_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;

ALTER ROLE chatbot_app SET row_security = on;

-- Needs superuser, so it is created here. Used from Phase 8 (knowledge base).
CREATE EXTENSION IF NOT EXISTS vector;

ALTER DATABASE :"DBNAME" OWNER TO chatbot_owner;
ALTER SCHEMA public OWNER TO chatbot_owner;

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO chatbot_app;

-- Tables and sequences created later by chatbot_owner (migrations) are usable by chatbot_app.
ALTER DEFAULT PRIVILEGES FOR ROLE chatbot_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO chatbot_app;
ALTER DEFAULT PRIVILEGES FOR ROLE chatbot_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO chatbot_app;
EOSQL
