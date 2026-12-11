-- Google closed gemini-2.5-flash to accounts created recently (the provider answers 404 "no longer
-- available to new users"), so a new company could not use the model the catalog offered first.
-- Grow the catalog with the newer models and put ones that work for new accounts first. Nothing is
-- removed: older accounts still use the 2.5 models, and rows the platform team added are left alone.
-- Forward-only and repeatable.
INSERT INTO llm_models (provider, model_id, position) VALUES
  ('google', 'gemini-3.5-flash', 1),
  ('google', 'gemini-3.8-flash', 2),
  ('google', 'gemini-3.7-flash', 3),
  ('google', 'gemini-3.6-flash', 4),
  ('google', 'gemini-3.5-flash-lite', 5),
  ('google', 'gemini-3.1-pro-preview', 6),
  ('google', 'gemini-3.1-flash-lite', 7),
  ('google', 'gemini-3-flash-preview', 8),
  ('google', 'gemini-2.5-flash', 9),
  ('google', 'gemini-2.5-pro', 10),
  ('google', 'gemini-2.5-flash-lite', 11),
  ('anthropic', 'claude-sonnet-5-5', 1),
  ('anthropic', 'claude-haiku-5-5', 2),
  ('anthropic', 'claude-opus-5-5', 3),
  ('anthropic', 'claude-fable-5-2', 4)
ON CONFLICT (provider, model_id) DO UPDATE SET position = EXCLUDED.position;
