// Error codes, HttpsError codes and the mapping of Firestore errors (spec §6). No emulator.
import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ApiError, RPC, toApiError } from '../../../functions/src/errors.ts';

describe('errors', () => {
  it('HttpsError codes follow the table (D36 §2.4)', () => {
    deepStrictEqual(
      Object.entries(RPC).map(([k, v]) => `${k} ${v}`),
      [
        'BAD_REQUEST invalid-argument', 'UNAUTHENTICATED unauthenticated', 'NOT_MEMBER permission-denied', 'NOT_ALLOWED permission-denied',
        'MEMBER_GONE not-found', 'API_UNSUPPORTED unimplemented', 'LAST_ADMIN failed-precondition', 'SOLE_ADMIN failed-precondition',
        'LIBRARY_EXISTS already-exists', 'INVITE_INVALID failed-precondition', 'CREATOR_CODE_INVALID failed-precondition',
        'BUSY resource-exhausted', 'INTERNAL internal', 'UNAVAILABLE unavailable', 'NOT_CONFIGURED failed-precondition',
        'KEY_UNAVAILABLE failed-precondition', 'TOKEN_INVALID unauthenticated', 'TOKEN_STALE unauthenticated', 'WRONG_CLIENT failed-precondition',
      ],
    );
  });
  it('details carry the code, and libs when there are some', () => {
    deepStrictEqual(new ApiError('BUSY').details(), { code: 'BUSY' });
    deepStrictEqual(new ApiError('SOLE_ADMIN', ['x']).details(), { code: 'SOLE_ADMIN', libs: ['x'] });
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
