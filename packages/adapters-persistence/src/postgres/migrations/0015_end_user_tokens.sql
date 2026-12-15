-- Short-lived credentials for a company's own users (ADR 0010, 0011). The secret is never stored:
-- only its SHA-256, so a token can be revoked by lookup and nothing can be read back from it.
-- Platform-level like `api_keys` (company_id, no RLS): the lookup by hash happens before the
-- tenant is known. Forward-only: never edit this file after it ships, add a new one.
CREATE TABLE end_user_tokens (
  id          uuid        PRIMARY KEY,
  company_id  uuid        NOT NULL REFERENCES companies (id),
  -- The company's own id for the person. Opaque to the platform.
  external_id text        NOT NULL,
  -- Only `identified` exists; `guest` joins later without a rewrite.
  kind        text        NOT NULL CHECK (kind IN ('identified')),
  -- Set only by the company's signed backend call, size-capped before it gets here.
  attributes  jsonb       NOT NULL,
  token_hash  text        NOT NULL UNIQUE,
  created_at  timestamptz NOT NULL,
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz
);
CREATE INDEX end_user_tokens_person_idx ON end_user_tokens (company_id, external_id);
