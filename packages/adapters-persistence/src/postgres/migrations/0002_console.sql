-- Accounts and console data: companies, users, platform API keys, activity log, user settings.
-- These are platform-level records (no tenant_id, no RLS yet): the console reads across
-- companies on purpose. Forward-only: never edit this file after it ships, add a new one.

CREATE TABLE companies (
  id          uuid        PRIMARY KEY,
  name        text        NOT NULL,
  domain      text        NOT NULL,
  admin_email text        NOT NULL,
  status      text        NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'suspended')),
  created_at  timestamptz NOT NULL,
  decided_at  timestamptz,
  reason      text,
  notice      text        CHECK (notice IN ('approved', 'reactivated')),
  cap         jsonb       NOT NULL,
  limits      jsonb       NOT NULL,
  rules       jsonb       NOT NULL,
  byok        jsonb
);

CREATE TABLE users (
  id            uuid        PRIMARY KEY,
  email         text        NOT NULL,
  password_hash text        NOT NULL,
  role          text        NOT NULL CHECK (role IN ('super', 'company')),
  company_id    uuid        REFERENCES companies (id),
  created_at    timestamptz NOT NULL,
  CHECK ((role = 'company') = (company_id IS NOT NULL))
);
CREATE UNIQUE INDEX users_email_lower_idx ON users (lower(email));

CREATE TABLE api_keys (
  id          uuid        PRIMARY KEY,
  company_id  uuid        NOT NULL REFERENCES companies (id),
  label       text        NOT NULL,
  prefix      text        NOT NULL,
  last4       text        NOT NULL,
  key_hash    text        NOT NULL UNIQUE,
  created_by  text        NOT NULL CHECK (created_by IN ('super', 'company')),
  created_at  timestamptz NOT NULL,
  revoked_at  timestamptz
);
CREATE INDEX api_keys_company_idx ON api_keys (company_id);

-- Append-only (nothing updates or deletes it).
CREATE TABLE activity_log (
  id  uuid        PRIMARY KEY,
  at  timestamptz NOT NULL,
  text text       NOT NULL
);
CREATE INDEX activity_log_at_idx ON activity_log (at DESC);

CREATE TABLE user_settings (
  user_id  uuid  PRIMARY KEY REFERENCES users (id),
  settings jsonb NOT NULL
);
