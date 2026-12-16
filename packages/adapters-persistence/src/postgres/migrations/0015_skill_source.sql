-- How a company gives the assistant its tools: skills it registers by hand ('api') or the tools of
-- its MCP servers ('mcp'). One way or the other, never both; the console refuses to switch while
-- tools of the other way are still there. A company that already connected an MCP server is on MCP.
ALTER TABLE companies ADD COLUMN skill_source text NOT NULL DEFAULT 'api'
  CHECK (skill_source IN ('api', 'mcp'));
UPDATE companies SET skill_source = 'mcp'
  WHERE id IN (SELECT company_id FROM mcp_servers);
