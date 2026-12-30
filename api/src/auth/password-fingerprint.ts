import { createHash } from 'crypto';

/**
 * Short fingerprint of the stored password hash, carried in tokens issued here as `pwv`.
 * When the password changes (in this service or in backend) the fingerprint no longer
 * matches and every earlier token is refused (finding N-06). It reveals nothing usable
 * about the password.
 */
export function passwordFingerprint(passwordHash: string | null | undefined): string {
  return createHash('sha256').update(`pwv:${passwordHash ?? ''}`).digest('hex').slice(0, 16);
}
