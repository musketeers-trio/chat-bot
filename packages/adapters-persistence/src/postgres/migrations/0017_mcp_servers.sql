-- MCP servers as a skill source: a company registers one MCP endpoint and the platform reads its
-- tools (`tools/list`). Each tool becomes a skill of kind 'mcp' named `serverSlug__tool`, switched
-- off until the company approves it. The access token is stored sealed (AES-256-GCM, tied to the
-- server), never in the clear. Same scoping as `skills`: every query filters by company.
CREATE TABLE mcp_servers (
  id               uuid        PRIMARY KEY,
  company_id       uuid        NOT NULL REFERENCES companies (id),
  slug             text        NOT NULL,
  url              text        NOT NULL,
  access_token     text,
  protocol_version text,
  synced_at        timestamptz,
  created_at       timestamptz NOT NULL,
  updated_at       timestamptz NOT NULL,
  UNIQUE (company_id, slug),
  -- Lets `skills` reference a server of the same company only.
  UNIQUE (company_id, id)
);

ALTER TABLE skills DROP CONSTRAINT skills_kind_check;
ALTER TABLE skills ADD CONSTRAINT skills_kind_check CHECK (kind IN ('webhook', 'http', 'mcp'));
ALTER TABLE skills ADD COLUMN mcp_server_id uuid;
ALTER TABLE skills ADD COLUMN mcp_tool text;
-- Removing a server removes the skills that came from it, in the same statement.
ALTER TABLE skills ADD CONSTRAINT skills_mcp_server_fk
  FOREIGN KEY (company_id, mcp_server_id) REFERENCES mcp_servers (company_id, id) ON DELETE CASCADE;
-- An 'mcp' skill always names its server and tool; no other kind does.
ALTER TABLE skills ADD CONSTRAINT skills_mcp_fields
  CHECK ((kind = 'mcp') = (mcp_server_id IS NOT NULL AND mcp_tool IS NOT NULL));
