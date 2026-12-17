-- A company connects several apps. Each app has its own keys (test, production), its own skills
-- and, later, its own AI, rules and knowledge. Apps never share skills. Platform-level like
-- `api_keys` and `skills` (company_id, no RLS): every query filters by company.
CREATE TABLE apps (
  id         uuid        PRIMARY KEY,
  company_id uuid        NOT NULL REFERENCES companies (id),
  name       text        NOT NULL,
  created_at timestamptz NOT NULL,
  -- What the company set up for the app in the console (AI, pieces, own rules, sources, canvas).
  config     jsonb       NOT NULL DEFAULT '{}',
  -- Lets keys and skills reference an app of the same company only.
  CONSTRAINT apps_company_id_key UNIQUE (company_id, id)
);

-- Nullable until creating a key or a skill requires an app; a later migration makes it NOT NULL.
-- A revoked key keeps its app; a key never moves to another app.
ALTER TABLE api_keys ADD COLUMN app_id uuid;
ALTER TABLE api_keys ADD CONSTRAINT api_keys_app_fk
  FOREIGN KEY (company_id, app_id) REFERENCES apps (company_id, id);
CREATE INDEX api_keys_app_idx ON api_keys (app_id);

-- The skill's own rule, in the company's words. `confirm` and `access` hold the rest of it.
ALTER TABLE skills ADD COLUMN app_id uuid;
ALTER TABLE skills ADD COLUMN rule text NOT NULL DEFAULT '';
ALTER TABLE skills ADD CONSTRAINT skills_app_fk
  FOREIGN KEY (company_id, app_id) REFERENCES apps (company_id, id);
CREATE INDEX skills_app_idx ON skills (app_id);

-- Backfill. Until now the console treated each active key as one app, keyed by the key's id, so
-- each active key becomes the app with that same id and the key's label as its name.
INSERT INTO apps (id, company_id, name, created_at)
  SELECT id, company_id, label, created_at FROM api_keys WHERE revoked_at IS NULL;
UPDATE api_keys SET app_id = id WHERE revoked_at IS NULL;

-- Skills were per company. They go to the company's oldest app; a company with skills and no
-- active key gets one app for them.
INSERT INTO apps (id, company_id, name, created_at)
  SELECT gen_random_uuid(), s.company_id, 'Mi app', now()
  FROM (SELECT DISTINCT company_id FROM skills) s
  WHERE NOT EXISTS (SELECT 1 FROM apps a WHERE a.company_id = s.company_id);
UPDATE skills s SET app_id = (
  SELECT a.id FROM apps a WHERE a.company_id = s.company_id ORDER BY a.created_at, a.id LIMIT 1
);

-- Audit row for the change this migration made (only when it made one).
INSERT INTO activity_log (id, at, text)
  SELECT gen_random_uuid(), now(),
         format('Migración 0020: %s apps creadas desde keys activas y %s app «Mi app» para skills sin key',
                from_keys, for_skills)
  FROM (
    SELECT (SELECT count(*) FROM apps a WHERE EXISTS (SELECT 1 FROM api_keys k WHERE k.id = a.id)) AS from_keys,
           (SELECT count(*) FROM apps a WHERE NOT EXISTS (SELECT 1 FROM api_keys k WHERE k.id = a.id)) AS for_skills
  ) c
  WHERE from_keys + for_skills > 0;
