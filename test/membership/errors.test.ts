// Error codes, statuses and the mapping of Firestore errors (spec §6). No emulator.
import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ApiError, STATUS, toApiError } from '../../functions/src/errors.ts';

describe('errors', () => {
  it('statuses follow the table', () => {
    deepStrictEqual(
      Object.entries(STATUS).map(([k, v]) => `${k} ${v}`),
      [
        'BAD_REQUEST 400', 'UNAUTHENTICATED 401', 'NOT_MEMBER 403', 'NOT_ALLOWED 403', 'MEMBER_GONE 404', 'API_UNSUPPORTED 404',
        'LAST_ADMIN 409', 'SOLE_ADMIN 409', 'LIBRARY_EXISTS 409', 'INVITE_INVALID 410', 'CREATOR_CODE_INVALID 410', 'BUSY 429',
        'INTERNAL 500', 'UNAVAILABLE 503', 'NOT_CONFIGURED 503', 'KEY_UNAVAILABLE 503',
      ],
    );
  });
  it('an ApiError passes through with its libs', () => {
    const e = new ApiError('SOLE_ADMIN', ['x']);
    strictEqual(toApiError(e), e);
    deepStrictEqual(e.libs, ['x']);
  });
  it('Firestore codes: exhausted is BUSY; unavailable, deadline and aborted are UNAVAILABLE; the rest INTERNAL', () => {
    const c = (code: unknown) => toApiError(Object.assign(new Error('x'), { code })).code;
    strictEqual(c(8), 'BUSY');
    for (const n of [14, 4, 10]) strictEqual(c(n), 'UNAVAILABLE');
    for (const n of [2, 13, 'auth/internal-error', undefined]) strictEqual(c(n), 'INTERNAL');
    strictEqual(toApiError('boom').code, 'INTERNAL');
    strictEqual(toApiError(null).code, 'INTERNAL');
  });
});
