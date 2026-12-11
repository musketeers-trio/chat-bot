-- The AI providers a company may connect and the models listed for each, read by the console and
-- the API (`GET /models`). Platform-level data (no tenant_id): the platform team edits it, a new
-- model is one row, no deploy. The model list is a guide, not a gate. Forward-only.
CREATE TABLE llm_providers (
  provider  text    PRIMARY KEY CHECK (provider IN ('openai', 'anthropic', 'google')),
  label     text    NOT NULL,
  -- Can answer chats today. Must match the providers the run engine has an adapter for.
  supported boolean NOT NULL DEFAULT false,
  position  integer NOT NULL
);

CREATE TABLE llm_models (
  provider  text    NOT NULL REFERENCES llm_providers (provider),
  model_id  text    NOT NULL,
  position  integer NOT NULL,
  PRIMARY KEY (provider, model_id)
);

INSERT INTO llm_providers (provider, label, supported, position) VALUES
  ('anthropic', 'Anthropic', false, 1),
  ('google',    'Google',    true,  2),
  ('openai',    'OpenAI',    false, 3);

INSERT INTO llm_models (provider, model_id, position) VALUES
  ('anthropic', 'claude-sonnet-5-5', 1),
  ('anthropic', 'claude-haiku-5-5',  2),
  ('google',    'gemini-2.5-flash',        1),
  ('google',    'gemini-3.5-flash',        2),
  ('google',    'gemini-3.8-flash',        3),
  ('google',    'gemini-3.1-pro-preview',  4),
  ('openai',    'gpt-5',             1),
  ('openai',    'gpt-5-mini',        2);
