-- [fork] W26: when the key was archived (unix seconds); NULL = not archived.
-- An archived key is always revoked, so authentication only checks status.
ALTER TABLE api_keys ADD COLUMN archived_at INTEGER;
