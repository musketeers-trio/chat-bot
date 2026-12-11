-- Native HTTP skills: a skill can be a plain REST call to an API the company already has, besides
-- the platform's signed webhook. Existing rows keep their behaviour (webhook, POST, may write).
ALTER TABLE skills ADD COLUMN kind text NOT NULL DEFAULT 'webhook' CHECK (kind IN ('webhook', 'http'));
ALTER TABLE skills ADD COLUMN method text NOT NULL DEFAULT 'POST'
  CHECK (method IN ('GET', 'POST', 'PUT', 'PATCH', 'DELETE'));
ALTER TABLE skills ADD COLUMN access text NOT NULL DEFAULT 'write' CHECK (access IN ('read', 'write'));
-- A webhook skill is always a POST.
ALTER TABLE skills ADD CONSTRAINT skills_webhook_is_post CHECK (kind = 'http' OR method = 'POST');
