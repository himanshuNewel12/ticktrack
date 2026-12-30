import { Logger } from '@nestjs/common';

/**
 * Rate-limit rejections are logged in aggregate (finding R-01): the first rejection of a
 * client in a minute gets one warning line, and one summary line per minute gives the
 * totals. A flood therefore costs a few log lines, not one per request.
 */
const logger = new Logger('RateLimit');
const SUMMARY_MS = 60_000;

let rejected = 0;
const clients = new Map<string, string>(); // identity -> source of the first rejection
let timer: NodeJS.Timeout | null = null;

function flush() {
  if (rejected > 0) {
    logger.warn(`${rejected} request(s) rejected by rate limits from ${clients.size} client(s) in the last minute`);
  }
  rejected = 0;
  clients.clear();
}

export function recordThrottled(identity: string, source: string, path: string) {
  if (!timer) {
    timer = setInterval(flush, SUMMARY_MS);
    timer.unref();
  }
  rejected += 1;
  if (!clients.has(identity) && clients.size < 10_000) {
    clients.set(identity, source);
    logger.warn(`Rate limit reached (${source}) for ${identity} on ${path.slice(0, 200)}`);
  }
}

/** Test helper. */
export function throttleLogSnapshot() {
  return { rejected, clients: clients.size };
}

export function resetThrottleLog() {
  rejected = 0;
  clients.clear();
}
