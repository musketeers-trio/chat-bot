-- The credential of the person who is talking, handed over by the company's app so the assistant
-- can call the company's API as that person. Only ciphertext (AES-256-GCM, tied to the
-- conversation) is stored. One per conversation; it is removed with the conversation.
-- Same shape as the other tenant tables (tenant_id first, composite keys); row-level security is
-- turned on for every tenant table together in F2.
CREATE TABLE end_user_credentials (
  tenant_id        uuid        NOT NULL,
  conversation_id  uuid        NOT NULL,
  sealed           text        NOT NULL,
  expires_at       timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, conversation_id),
  FOREIGN KEY (tenant_id, conversation_id) REFERENCES conversations (tenant_id, id)
);

-- A skill can act with the person's credential instead of only being signed by the platform.
ALTER TABLE skills ADD COLUMN auth text NOT NULL DEFAULT 'none' CHECK (auth IN ('none', 'user_token'));
-- Only a plain REST call can carry it: a webhook never receives the person's credential.
ALTER TABLE skills ADD CONSTRAINT skills_user_token_is_http CHECK (auth = 'none' OR kind = 'http');
