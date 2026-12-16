-- How a company's embedded chat looks and where it may be shown (ADR 0011, points 8 and 10).
-- Platform-level like `api_keys` and `end_user_tokens` (company_id, no RLS): the origin lookup
-- runs before any tenant is known (CORS preflight). Forward-only: never edit this file after it
-- ships, add a new one.
CREATE TABLE embed_configs (
  company_id      uuid        PRIMARY KEY REFERENCES companies (id),
  theme           text        NOT NULL CHECK (theme IN ('light', 'dark', 'auto')),
  greeting        text        NOT NULL,
  -- Normalized `scheme://host[:port]` origins, validated before they get here.
  allowed_origins jsonb       NOT NULL,
  updated_at      timestamptz NOT NULL
);
-- Finds a company by an origin it lists (the preflight lookup).
CREATE INDEX embed_configs_origins_idx ON embed_configs USING gin (allowed_origins);
