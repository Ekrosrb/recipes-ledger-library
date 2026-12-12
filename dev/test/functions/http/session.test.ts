// Op session through the Functions emulator: the built function, as the phone calls it.
// The fake Google token is accepted because the function runs in the emulator on the demo project demo-rl.
import { deepStrictEqual as eq, ok, strictEqual } from 'node:assert/strict';
import { describe, it } from 'node:test';
import { json } from '../../vectors/files.ts';
import { clearAll, db, L, P, seed } from '../support.ts';
import { DEV_CLIENT, googleToken, RELEASE_CLIENT } from '../google.ts';
import { client } from './callable.ts';

const uids = json('session/v1/uid.json') as { cases: Array<{ sub: string; uid: string }> };
const SUB = 'dev-0123456789abcdef';
const UID = uids.cases.find((c) => c.sub === SUB)!.uid;

const fail = (a: Awaited<ReturnType<Awaited<ReturnType<typeof client>>['call']>>, code: string, detail: string): void => {
  ok(!a.ok, JSON.stringify(a));
  strictEqual(a.code, code);
  eq(a.details, { code: detail });
};

describe('session through the Functions emulator', () => {
  it('SS1 fake Google token -> custom token -> sign-in on the Auth emulator -> `keys` as the expected uid', async () => {
    await clearAll();
    await seed();
    await db.doc(P.member(UID)).set({ uid: UID, role: 'viewer', name: Buffer.alloc(40, 1), joinedAt: new Date() });

    const anon = await client(null);
    const g = googleToken();
    const a = await anon.call('session', g);
    ok(a.ok, JSON.stringify(a));
    eq(Object.keys(a.data).sort(), ['token', 'uid']);
    strictEqual(a.data.uid, UID);

    // U7: the Auth emulator takes the token the Admin SDK made inside the Functions emulator
    const me = await client({ token: a.data.token });
    const k = await me.call('keys', { lib: L });
    ok(k.ok, JSON.stringify(k));
    strictEqual(k.data.lib, L);
    strictEqual(k.data.keys.length, 2);
    // request.auth.uid is the uid the session op returned: it is the member document that let this call through
    const other = await client('uid-someone-else');
    const denied = await other.call('keys', { lib: L });
    ok(!denied.ok);
    strictEqual(denied.code, 'permission-denied');
  });

  it('SS2 either Android client works; the nonce of another project, another client, a stale token and bad data are refused', async () => {
    const c = await client(null);
    for (const azp of [RELEASE_CLIENT, DEV_CLIENT]) ok((await c.call('session', googleToken({ claims: { azp } }))).ok);
    fail(await c.call('session', googleToken({ project: 'demo-other' })), 'unauthenticated', 'TOKEN_INVALID');
    const g = googleToken();
    fail(await c.call('session', { idToken: g.idToken, salt: 'BBBBBBBBBBBBBBBBBBBBBB' }), 'unauthenticated', 'TOKEN_INVALID');
    fail(await c.call('session', googleToken({ claims: { azp: '1-abc.apps.googleusercontent.com' } })), 'failed-precondition', 'WRONG_CLIENT');
    fail(await c.call('session', googleToken({ claims: { aud: 'other' } })), 'failed-precondition', 'WRONG_CLIENT');
    const old = Math.floor(Date.now() / 1000) - 400;
    fail(await c.call('session', googleToken({ claims: { iat: old, exp: old + 3600 } })), 'unauthenticated', 'TOKEN_STALE');
    fail(await c.call('session', { idToken: 'x', salt: 'y' }), 'invalid-argument', 'BAD_REQUEST');
    fail(await c.call('session', {}), 'invalid-argument', 'BAD_REQUEST');
  });
});
