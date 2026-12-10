// S1, S2: the built function in the Functions emulator, real emulator tokens, plain fetch (spec §7).
import { deepStrictEqual as eq, ok, strictEqual } from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import {
  authUserExists, clearAll, CODE, data, has, invite, L, NEW_LIB, NEW_LIB2, P, pad26, setCreator, setCreatorCode, SECRET, tree, makeLib,
} from '../support.ts';

const AUTH = process.env['FIREBASE_AUTH_EMULATOR_HOST']!;
const BASE = process.env['RL_API_BASE'] ?? 'http://127.0.0.1:5001/demo-rl/us-central1/rlApi';

const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');

// The Auth emulator signs in an unsigned custom token and returns a real emulator ID token.
async function signIn(uid: string): Promise<string> {
  const iat = Math.floor(Date.now() / 1000);
  const custom = [
    b64({ alg: 'none', typ: 'JWT' }),
    b64({ iss: 'firebase-auth-emulator@example.com', sub: 'firebase-auth-emulator@example.com', aud: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit', uid, iat, exp: iat + 3600 }),
    '',
  ].join('.');
  const r = await fetch(`http://${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=fake`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: custom, returnSecureToken: true }),
  });
  if (!r.ok) throw new Error(`sign in: ${r.status} ${await r.text()}`);
  return ((await r.json()) as { idToken: string }).idToken;
}

interface Out { status: number; body: any }
async function api(path: string, body: unknown, as?: string, method = 'POST'): Promise<Out> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (as) headers['authorization'] = `Bearer ${as}`;
  const r = await fetch(BASE + path, { method, headers, ...(method === 'POST' ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : undefined };
}

const err = (o: Out): string => o.body?.error?.code;

describe('HTTP through the Functions emulator', () => {
  const T: Record<string, string> = {};
  before(async () => {
    await clearAll();
    for (const u of ['ann', 'bob', 'cy', 'dee']) T[u] = await signIn(`uid-${u}`);
  });

  it('S1 create, join (2 users), role, remove, leave, delete, erase account', async () => {
    await setCreator('uid-ann');
    let r = await api('/v1/libraries', { lib: NEW_LIB }, T['ann']);
    strictEqual(r.status, 200);
    eq(r.body, { lib: NEW_LIB, role: 'admin', keyGen: 0, created: true });

    await invite(pad26('inva'), 'editor', 'uid-ann', {}, NEW_LIB);
    await invite(pad26('invb'), 'viewer', 'uid-ann', {}, NEW_LIB);
    r = await api('/v1/join', { lib: NEW_LIB, invite: pad26('inva'), secret: SECRET }, T['bob']);
    eq(r.body, { lib: NEW_LIB, role: 'editor', keyGen: 0, joined: true });
    r = await api('/v1/join', { lib: NEW_LIB, invite: pad26('invb'), secret: SECRET }, T['cy']);
    eq(r.body, { lib: NEW_LIB, role: 'viewer', keyGen: 0, joined: true });

    r = await api('/v1/members/role', { lib: NEW_LIB, member: 'uid-bob', role: 'viewer' }, T['ann']);
    eq(r.body, { member: 'uid-bob', role: 'viewer', changed: true });

    r = await api('/v1/members/remove', { lib: NEW_LIB, member: 'uid-cy' }, T['ann']);
    eq(r.body, { member: 'uid-cy', removed: true, keyGen: 1 });
    ok(await has(P.key(1, NEW_LIB)));

    r = await api('/v1/me/delete', { lib: NEW_LIB }, T['bob']);
    eq(r.body, { libs: [{ lib: NEW_LIB, result: 'left', keyGen: 2 }] });

    r = await api('/v1/libraries/delete', { lib: NEW_LIB }, T['ann']);
    strictEqual(r.status, 200);
    eq(r.body, { done: true });
    eq(await tree(NEW_LIB), []);

    r = await api('/v1/me/delete', { all: true }, T['ann']);
    eq(r.body, { libs: [], account: 'deleted' });
    ok(!(await has('creators/uid-ann')));
    ok(!(await authUserExists('uid-ann')));
  });

  it('S2 every error code that a route can return, once, with its status', async () => {
    await clearAll();
    for (const u of ['ann', 'bob', 'cy', 'dee']) T[u] = await signIn(`uid-${u}`);
    await makeLib(L, { 'uid-ann': 'admin', 'uid-bob': 'editor' }, { createdBy: 'uid-bob' });
    await makeLib(pad26('solo'), { 'uid-bob': 'admin', 'uid-cy': 'viewer' });
    await invite(pad26('inva'), 'editor', 'uid-ann', {}, L);
    await setCreatorCode(CODE, -1000);
    await setCreator('uid-ann');

    const expect = async (o: Out, status: number, code: string, libs?: string[]): Promise<void> => {
      strictEqual(o.status, status, JSON.stringify(o.body));
      strictEqual(err(o), code);
      eq(o.body.error.libs, libs);
    };
    await expect(await api('/v1/libraries/delete', { lib: 'x' }, T['ann']), 400, 'BAD_REQUEST');
    await expect(await api('/v1/libraries/delete', { lib: L }), 401, 'UNAUTHENTICATED');
    await expect(await api('/v1/libraries/delete', { lib: L }, T['cy']), 403, 'NOT_MEMBER');
    await expect(await api('/v1/libraries/delete', { lib: L }, T['bob']), 403, 'NOT_ALLOWED');
    await expect(await api('/v1/members/role', { lib: L, member: 'uid-dee', role: 'viewer' }, T['ann']), 404, 'MEMBER_GONE');
    await expect(await api('/v1/nothing', {}, T['ann']), 404, 'API_UNSUPPORTED');
    await expect(await api('/v1/libraries', {}, T['ann'], 'GET'), 404, 'API_UNSUPPORTED');
    await expect(await api('/v1/members/role', { lib: L, member: 'uid-ann', role: 'viewer' }, T['ann']), 409, 'LAST_ADMIN');
    await expect(await api('/v1/me/delete', { lib: pad26('solo') }, T['bob']), 409, 'SOLE_ADMIN', [pad26('solo')]);
    await expect(await api('/v1/libraries', { lib: L }, T['ann']), 409, 'LIBRARY_EXISTS');
    await expect(await api('/v1/join', { lib: L, invite: pad26('inva'), secret: pad26('wrong') }, T['dee']), 410, 'INVITE_INVALID');
    await expect(await api('/v1/libraries', { lib: NEW_LIB2, code: CODE }, T['dee']), 410, 'CREATOR_CODE_INVALID');
    strictEqual((await data(P.lib(L)))?.['v'], 1);
    // not reachable here: BUSY, INTERNAL, UNAVAILABLE (need a failing Firestore), KEY_UNAVAILABLE and
    // NOT_CONFIGURED (the placeholder vault always loads inside the emulator). In-process tests cover the first three.
  });
});
