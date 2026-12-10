-- The platform team can turn an account off. A disabled user cannot sign in or call the API.
ALTER TABLE users ADD COLUMN disabled_at timestamptz;
