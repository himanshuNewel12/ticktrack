/**
 * Time-boxed login lock-out (finding F-06). After MAX_FAILED_LOGINS wrong passwords the
 * account is refused for LOCK window, then one more attempt is allowed; another failure
 * re-arms the lock. `isActive` is never touched here, so it stays an HR status only.
 *
 * No extra column is needed: the failed-login update itself bumps `User.updatedAt`, which
 * marks the start of the lock window.
 */
export const MAX_FAILED_LOGINS = 5;

export function lockWindowMs(): number {
  const minutes = Number(process.env.LOGIN_LOCK_MINUTES);
  return (Number.isFinite(minutes) && minutes > 0 ? minutes : 15) * 60 * 1000;
}

export function isLoginLocked(
  user: { failedAttempts: number; updatedAt: Date },
  now: number = Date.now(),
): boolean {
  if (user.failedAttempts < MAX_FAILED_LOGINS) return false;
  return now - new Date(user.updatedAt).getTime() < lockWindowMs();
}
