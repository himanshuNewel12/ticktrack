-- ============================================================================
-- Findings F-04 / N-03, step 2: invalidate every stored refresh token.
--
-- Earlier builds stored refresh tokens in plain text. This build only accepts hashed
-- tokens, but plain-text rows remain readable in the database and its backups, and
-- backend may still accept them. Deleting them ends that exposure.
--
-- EFFECT: signs out EVERY session, web (backend) and mobile, because the table is shared.
-- The TickTrack app signs in again automatically; web users must log in again.
--
-- Run after f04-scrub-stored-credentials.sql, together with the forced password reset:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f f04-step2-revoke-refresh-tokens.sql
-- ============================================================================

BEGIN;
DELETE FROM "RefreshToken";
COMMIT;

-- Verification (should return 0):
-- SELECT count(*) FROM "RefreshToken";
