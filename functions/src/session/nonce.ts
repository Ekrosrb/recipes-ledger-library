// The sign-in nonce (D38 §2.3): the phone puts b64url(SHA-256("rl-session-v1|" + projectId + "|" + salt)) in the Google
// request. The function recomputes it with its own project id, so a token made for one project fails at another.
import { createHash, timingSafeEqual } from 'node:crypto';

const SALT = /^[A-Za-z0-9_-]{22}$/;

export const isSalt = (x: unknown): x is string => typeof x === 'string' && SALT.test(x);

export const nonceFor = (projectId: string, salt: string): string =>
  createHash('sha256').update(`rl-session-v1|${projectId}|${salt}`, 'utf8').digest('base64url');

/** Constant time for equal lengths; different lengths are simply different. */
export function sameNonce(expected: string, got: unknown): boolean {
  if (typeof got !== 'string') return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(got, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}
