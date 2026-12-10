-- The company's own provider key (BYOK), sealed with AES-256-GCM by the application before it
-- reaches the database. Only ciphertext is stored here, never the key. It is a separate column so
-- it cannot be read by accident with the rest of the company.
ALTER TABLE companies ADD COLUMN byok_secret text;
