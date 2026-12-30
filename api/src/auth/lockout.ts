import { Injectable, Logger } from '@nestjs/common';

/**
 * Password-login lock-out (findings F-06, N-01).
 *
 * - Failures are counted per account AND client address. Five wrong passwords lock that
 *   account for that address only, so a stranger cannot lock a user out of their own
 *   device. When the lock ends the counter starts again from zero.
 * - Failures from all addresses together never lock the account (finding R-02): that
 *   would let anyone with enough addresses keep a user from signing in on a new device.
 *   Instead, from ACCOUNT_DELAY_AFTER failures in a window every password attempt for
 *   the account is slowed down (250 ms, doubling, at most 5 s) and the correct password
 *   still works. Guessing stays bounded by the per-address lock. At
 *   MAX_FAILURES_PER_ACCOUNT failures a warning is logged once per window so operators
 *   can react.
 * - The lock only blocks password logins. Existing sessions and token refresh are never
 *   affected, so a lock-out cannot be used to sign someone out.
 * - Nothing is written to the shared `User.failedAttempts` column: backend treats five
 *   failures there as a permanent lock and deactivates the account.
 *
 * State is in process memory (the shared schema is owned by backend and has no column for
 * it), so a restart clears it and instances do not share it.
 */
export const MAX_FAILED_LOGINS = 5;
export const ACCOUNT_DELAY_AFTER = 10;
export const MAX_FAILURES_PER_ACCOUNT = 50;
const BASE_DELAY_MS = 250;
const MAX_DELAY_MS = 5_000;
const MAX_TRACKED_KEYS = 50_000;

export function lockWindowMs(): number {
  const minutes = Number(process.env.LOGIN_LOCK_MINUTES);
  return (Number.isFinite(minutes) && minutes > 0 ? minutes : 15) * 60 * 1000;
}

interface Counter {
  failures: number;
  /** Start of the counting window. */
  since: number;
  /** Set once the limit is reached; the key is locked until this time. */
  lockedUntil?: number;
  /** Account counters only: the alert for this window has been logged. */
  alerted?: boolean;
}

@Injectable()
export class LoginAttemptService {
  private readonly logger = new Logger('LoginAttempts');
  private readonly perClient = new Map<string, Counter>();
  private readonly perAccount = new Map<string, Counter>();

  /** True while password logins for this account are refused from this address. */
  isLocked(accountKey: string, clientIp: string | undefined, now = Date.now()): boolean {
    return this.locked(this.perClient, clientKey(accountKey, clientIp), now);
  }

  /** Delay applied to every password attempt for this account (R-02); 0 normally. */
  accountDelayMs(accountKey: string, now = Date.now()): number {
    const entry = this.perAccount.get(accountKey);
    if (!entry || now - entry.since > lockWindowMs()) return 0;
    const excess = entry.failures - ACCOUNT_DELAY_AFTER;
    if (excess < 0) return 0;
    return Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** Math.min(excess, 10));
  }

  /** Waits out the account delay before the password is checked. */
  async slowDown(accountKey: string, now = Date.now()) {
    const delay = this.accountDelayMs(accountKey, now);
    if (delay > 0) await this.sleep(delay);
  }

  recordFailure(accountKey: string, clientIp: string | undefined, now = Date.now()) {
    this.bump(this.perClient, clientKey(accountKey, clientIp), MAX_FAILED_LOGINS, now);
    const account = this.bump(this.perAccount, accountKey, Number.POSITIVE_INFINITY, now);
    if (account.failures >= MAX_FAILURES_PER_ACCOUNT && !account.alerted) {
      account.alerted = true;
      this.logger.warn(
        `${account.failures} failed logins for ${maskAccount(accountKey)} from several addresses ` +
          `in ${Math.round(lockWindowMs() / 60000)} min; logins for this account are being slowed down`,
      );
    }
  }

  protected sleep(ms: number) {
    return new Promise<void>((resolve) => setTimeout(resolve, ms));
  }

  recordSuccess(accountKey: string, clientIp: string | undefined) {
    this.perClient.delete(clientKey(accountKey, clientIp));
  }

  private locked(map: Map<string, Counter>, key: string, now: number): boolean {
    const entry = map.get(key);
    if (!entry?.lockedUntil) return false;
    if (entry.lockedUntil > now) return true;
    map.delete(key); // lock over: the next failure counts as the first
    return false;
  }

  private bump(map: Map<string, Counter>, key: string, limit: number, now: number): Counter {
    const window = lockWindowMs();
    let entry = map.get(key);
    if (!entry || now - entry.since > window || (entry.lockedUntil && entry.lockedUntil <= now)) {
      entry = { failures: 0, since: now };
    }
    entry.failures += 1;
    if (entry.failures >= limit && !entry.lockedUntil) entry.lockedUntil = now + window;

    map.delete(key);
    if (map.size >= MAX_TRACKED_KEYS) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    map.set(key, entry);
    return entry;
  }
}

/** j***@example.com: enough for operators to find the account, not a full address in logs. */
function maskAccount(accountKey: string) {
  const [name, domain] = accountKey.split('@');
  return domain ? `${name.slice(0, 1)}***@${domain}` : `${accountKey.slice(0, 1)}***`;
}

function clientKey(accountKey: string, clientIp: string | undefined) {
  return `${accountKey}|${clientIp ?? 'unknown'}`;
}
