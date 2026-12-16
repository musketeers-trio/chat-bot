-- One platform API key for both directions. A key can be switched off for API calls (the
-- company's systems calling the platform) and switched on for MCP (the platform sending it as the
-- access token to the company's own MCP servers). For MCP the platform needs the secret itself,
-- so a copy is kept sealed (AES-256-GCM, tied to the key id), never in the clear, in a column the
-- key queries do not read.
ALTER TABLE api_keys ADD COLUMN api_enabled boolean NOT NULL DEFAULT true;
ALTER TABLE api_keys ADD COLUMN mcp_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE api_keys ADD COLUMN sealed_secret text;
-- Lets `mcp_servers` reference a key of the same company only.
ALTER TABLE api_keys ADD CONSTRAINT api_keys_company_id_key UNIQUE (company_id, id);

-- A server may use one of the company's keys as its token instead of a token of its own.
ALTER TABLE mcp_servers ADD COLUMN api_key_id uuid;
ALTER TABLE mcp_servers ADD CONSTRAINT mcp_servers_api_key_fk
  FOREIGN KEY (company_id, api_key_id) REFERENCES api_keys (company_id, id)
  ON DELETE SET NULL (api_key_id);
