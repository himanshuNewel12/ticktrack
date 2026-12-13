-- ============================================================================
-- Finding F-04: remove credentials already written to the shared database.
--
-- Run ONCE, by a DBA, AFTER the fixed application-api build is live (otherwise new
-- logins keep writing passwords). Take a backup first and keep it access-restricted:
-- the backup itself contains the plain-text passwords until it is destroyed.
--
-- psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f f04-scrub-stored-credentials.sql
-- ============================================================================

BEGIN;

-- 1. HTTP audit rows for /auth/* requests: drop the stored request body entirely
--    (POST /auth/login stored the plain-text password here).
UPDATE "AuditLog"
SET    details = jsonb_set(details::jsonb, '{body}', '"[omitted]"'::jsonb)
WHERE  action ~* '^(POST|PUT|PATCH) .*/auth(/|$)'
  AND  details IS NOT NULL
  AND  details::jsonb ? 'body';

-- 2. Any other HTTP audit row: remove credential-like keys from the top level of the body.
UPDATE "AuditLog"
SET    details = details::jsonb
         #- '{body,password}' #- '{body,newPassword}' #- '{body,oldPassword}'
         #- '{body,confirmPassword}' #- '{body,token}' #- '{body,resetToken}'
         #- '{body,refresh_token}' #- '{body,refreshToken}' #- '{body,otp}'
         #- '{body,pushToken}'
WHERE  details IS NOT NULL
  AND  jsonb_typeof(details::jsonb -> 'body') = 'object';

-- 3. Data-level User snapshots: strip the password hash, reset token and push token.
UPDATE "AuditLog"
SET    "before" = CASE WHEN "before" IS NULL THEN NULL ELSE "before"::jsonb
                    - 'password' - 'passwordResetToken' - 'passwordResetExpires' - 'expoPushToken' END,
       "after"  = CASE WHEN "after" IS NULL THEN NULL ELSE "after"::jsonb
                    - 'password' - 'passwordResetToken' - 'passwordResetExpires' - 'expoPushToken' END,
       details  = CASE WHEN details IS NULL THEN NULL ELSE details::jsonb
                    #- '{before,password}' #- '{before,passwordResetToken}'
                    #- '{before,passwordResetExpires}' #- '{before,expoPushToken}'
                    #- '{after,password}'  #- '{after,passwordResetToken}'
                    #- '{after,passwordResetExpires}'  #- '{after,expoPushToken}' END
WHERE  module = 'USER';

-- 4. ErrorLog request bodies: same credential keys.
UPDATE "ErrorLog"
SET    "requestBody" = "requestBody"::jsonb
         - 'password' - 'newPassword' - 'oldPassword' - 'confirmPassword' - 'token'
         - 'resetToken' - 'refresh_token' - 'refreshToken' - 'otp' - 'pushToken'
WHERE  "requestBody" IS NOT NULL
  AND  jsonb_typeof("requestBody"::jsonb) = 'object';

COMMIT;

-- 5. Invalidate every stored refresh token (they were stored verbatim). This signs out
--    ALL sessions, web (backend) and mobile, because the table is shared. Uncomment when
--    the force-password-reset below is scheduled.
-- DELETE FROM "RefreshToken";

-- 6. Not done here, needs an operational decision:
--    * Force a password reset for every user who logged in through application-api
--      (at least all administrators). There is no "must change password" column, so
--      this is done through the web admin or by e-mailing reset links.
--    * Restrict SELECT on "AuditLog" / "ErrorLog" to the roles that need it.
--    * Re-run step 1-4 checks on the backend service, which shares this code.

-- Verification (should return 0):
-- SELECT count(*) FROM "AuditLog" WHERE details::text ~* '"password"\s*:\s*"[^\[]';
