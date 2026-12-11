-- Skills: capabilities of a company's own app that the assistant may call. Each one is an HTTPS
-- endpoint the platform calls with a signed request. The signing secret is stored sealed
-- (AES-256-GCM, tied to the skill), never in the clear.
CREATE TABLE skills (
  id             uuid        PRIMARY KEY,
  company_id     uuid        NOT NULL REFERENCES companies (id),
  slug           text        NOT NULL,
  description    text        NOT NULL,
  url            text        NOT NULL,
  input_schema   jsonb       NOT NULL,
  timeout_ms     integer     NOT NULL CHECK (timeout_ms BETWEEN 1000 AND 30000),
  idempotent     boolean     NOT NULL DEFAULT false,
  enabled        boolean     NOT NULL DEFAULT true,
  version        integer     NOT NULL DEFAULT 1,
  signing_secret text        NOT NULL,
  created_at     timestamptz NOT NULL,
  updated_at     timestamptz NOT NULL,
  UNIQUE (company_id, slug)
);
