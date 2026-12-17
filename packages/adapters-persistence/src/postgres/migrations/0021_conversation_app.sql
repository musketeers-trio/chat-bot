-- The app a conversation was opened for (the app of the company key that opened it), so the run
-- uses that app's AI and skills. Nullable: threads opened before apps, by the console or with a
-- key that has no app have none and use what the company has. A plain column, not a foreign key:
-- tenant tables never depend on a platform table (see 0003).
ALTER TABLE conversations ADD COLUMN app_id uuid;
