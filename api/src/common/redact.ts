/**
 * Helpers that keep credentials and oversized payloads out of AuditLog, ErrorLog and
 * other stored diagnostics (findings F-04, F-10).
 */

/** Keys whose values are never stored, matched case-insensitively at any depth. */
const SENSITIVE_KEYS = new Set(
  [
    'password',
    'newPassword',
    'oldPassword',
    'currentPassword',
    'confirmPassword',
    'token',
    'accessToken',
    'access_token',
    'refreshToken',
    'refresh_token',
    'resetToken',
    'otp',
    'otpHash',
    'tokenHash',
    'secret',
    'pushToken',
    'expoPushToken',
    'passwordResetToken',
    'passwordResetExpires',
    'authorization',
    'cookie',
  ].map((k) => k.toLowerCase()),
);

export const REDACTED = '[REDACTED]';

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEYS.has(key.toLowerCase());
}

/** Deep copy of `value` with every sensitive key replaced by [REDACTED]. */
export function redactSensitive<T = unknown>(value: T, maxDepth = 8): T {
  return redact(value, maxDepth, new WeakSet()) as T;
}

function redact(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return value;
  // Prisma Decimal, Buffer and similar serialise through toJSON; keep that form.
  if (typeof (value as any).toJSON === 'function') return redact((value as any).toJSON(), depth, seen);
  if (seen.has(value as object)) return '[Circular]';
  if (depth <= 0) return '[Truncated]';
  seen.add(value as object);

  if (Array.isArray(value)) {
    return value.map((item) => redact(item, depth - 1, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    out[key] = isSensitiveKey(key) ? REDACTED : redact(inner, depth - 1, seen);
  }
  return out;
}

/**
 * Redacts, then caps the serialised size. Oversized values are replaced by a small
 * marker object so a single request cannot bloat the log tables.
 */
export function redactAndCap(value: unknown, maxBytes = 4096): unknown {
  if (value === undefined || value === null) return value;
  const redacted = redactSensitive(value);
  let json: string;
  try {
    json = JSON.stringify(redacted);
  } catch {
    return { truncated: true, reason: 'unserialisable' };
  }
  if (json === undefined) return undefined;
  if (Buffer.byteLength(json, 'utf8') <= maxBytes) return redacted;
  return { truncated: true, originalBytes: Buffer.byteLength(json, 'utf8'), preview: json.slice(0, 512) };
}

/** Strips CR/LF and other control characters so user input cannot forge log lines. */
export function sanitizeLogText(text: unknown, maxLength = 2048): string {
  return String(text ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .slice(0, maxLength);
}

/** Maximum nesting depth of a JSON value (objects and arrays). */
export function jsonDepth(value: unknown, limit = 64): number {
  if (value === null || typeof value !== 'object') return 0;
  if (limit <= 0) return Infinity;
  const children = Array.isArray(value) ? value : Object.values(value as Record<string, unknown>);
  let max = 0;
  for (const child of children) {
    max = Math.max(max, jsonDepth(child, limit - 1));
    if (max === Infinity) break;
  }
  return max + 1;
}
