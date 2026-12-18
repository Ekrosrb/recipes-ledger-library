// S1-S5: the built function in the Functions emulator, called with the Firebase JS SDK (D36 §2.4, D35 §14).
import { deepStrictEqual as eq, ok, strictEqual } from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import {
  authUserExists, clearAll, CODE, data, db, has, invite, L, L2, makeLib, NEW_LIB, NEW_LIB2, P, pad26, setCreator, setCreatorCode, SECRET,
  seed, tree, libKey,
} from '../support.ts';
import { client, FUNCTIONS_URL, type Answer, type Client } from './callable.ts';

const fail = (a: Answer, code: string, detailCode: string, libs?: string[]): void => {
  ok(!a.ok, `expected ${detailCode}, got ${JSON.stringify(a)}`);
  strictEqual(a.code, code, JSON.stringify(a));
  eq(a.details, libs ? { code: detailCode, libs } : { code: detailCode });
};
const good = (a: Answer): any => {
  ok(a.ok, JSON.stringify(a));
  return a.data;
};

describe('Callable `rl` through the Functions emulator', () => {
  const C: Record<string, Client> = {};
  before(async () => {
    await clearAll();
    for (const u of ['ann', 'bob', 'cy', 'dee']) C[u] = await client(`uid-${u}`);
  });

  it('S1 create, join (2 users), role, remove, leave, delete, erase account', async () => {
    await setCreator('uid-ann');
    const r = good(await C['ann']!.call('create', { lib: NEW_LIB }));
    eq(r, { lib: NEW_LIB, role: 'admin', keyGen: 0, created: true });

    await invite(pad26('inva'), 'editor', 'uid-ann', {}, NEW_LIB);
    await invite(pad26('invb'), 'viewer', 'uid-ann', {}, NEW_LIB);
    eq(good(await C['bob']!.call('join', { lib: NEW_LIB, invite: pad26('inva'), secret: SECRET })), { lib: NEW_LIB, role: 'editor', keyGen: 0, joined: true });
    eq(good(await C['cy']!.call('join', { lib: NEW_LIB, invite: pad26('invb'), secret: SECRET })), { lib: NEW_LIB, role: 'viewer', keyGen: 0, joined: true });

    eq(good(await C['ann']!.call('role', { lib: NEW_LIB, member: 'uid-bob', role: 'viewer' })), { member: 'uid-bob', role: 'viewer', changed: true });
    eq(good(await C['bob']!.call('mine')), { libs: [{ lib: NEW_LIB, role: 'viewer' }] });
    eq(good(await C['ann']!.call('remove', { lib: NEW_LIB, member: 'uid-cy' })), { member: 'uid-cy', removed: true, keyGen: 1, account: 'deleted' });
    ok(await has(P.key(1, NEW_LIB)));
    eq(good(await C['bob']!.call('meDelete', { lib: NEW_LIB })), { libs: [{ lib: NEW_LIB, result: 'left', keyGen: 2, account: 'deleted' }] });
    eq(good(await C['ann']!.call('deleteLibrary', { lib: NEW_LIB })), { done: true });
    eq(await tree(NEW_LIB), []);
    eq(good(await C['ann']!.call('meDelete', { all: true })), { libs: [], account: 'deleted' });
    ok(!(await has('creators/uid-ann')));
    ok(!(await authUserExists('uid-ann')));
  });

  it('S2 every error code that an op can return, once, with its HttpsError code', async () => {
    await clearAll();
    for (const u of ['ann', 'bob', 'cy', 'dee']) C[u] = await client(`uid-${u}`);
    await makeLib(L, { 'uid-ann': 'admin', 'uid-bob': 'editor' }, { createdBy: 'uid-bob' });
    await makeLib(pad26('solo'), { 'uid-bob': 'admin', 'uid-cy': 'viewer' });
    await invite(pad26('inva'), 'editor', 'uid-ann', {}, L);
    await setCreatorCode(CODE, -1000);
    await setCreator('uid-ann');

    fail(await C['ann']!.call('deleteLibrary', { lib: 'x' }), 'invalid-argument', 'BAD_REQUEST');
    fail(await C['cy']!.call('deleteLibrary', { lib: L }), 'permission-denied', 'NOT_MEMBER');
    fail(await C['bob']!.call('deleteLibrary', { lib: L }), 'permission-denied', 'NOT_ALLOWED');
    fail(await C['ann']!.call('role', { lib: L, member: 'uid-dee', role: 'viewer' }), 'not-found', 'MEMBER_GONE');
    fail(await C['ann']!.call('nothing'), 'unimplemented', 'API_UNSUPPORTED');
    fail(await C['ann']!.call('role', { lib: L, member: 'uid-ann', role: 'viewer' }), 'failed-precondition', 'LAST_ADMIN');
    fail(await C['bob']!.call('meDelete', { lib: pad26('solo') }), 'failed-precondition', 'SOLE_ADMIN', [pad26('solo')]);
    fail(await C['ann']!.call('create', { lib: L }), 'already-exists', 'LIBRARY_EXISTS');
    fail(await C['dee']!.call('join', { lib: L, invite: pad26('inva'), secret: pad26('wrong') }), 'failed-precondition', 'INVITE_INVALID');
    fail(await C['dee']!.call('create', { lib: NEW_LIB2, code: CODE }), 'failed-precondition', 'CREATOR_CODE_INVALID');
    strictEqual((await data(P.lib(L)))?.['v'], 1);
    // not reachable here: BUSY, INTERNAL, UNAVAILABLE (need a failing Firestore) and NOT_CONFIGURED (P1.3).
    // In-process tests cover the first three; KEY_UNAVAILABLE is S4.
  });

  it('S3 create, keys, join, keys, remove, keys twice, with real emulator tokens and the test secrets', async () => {
    await clearAll();
    for (const u of ['ann', 'bob', 'cy', 'dee']) C[u] = await client(`uid-${u}`);
    await setCreator('uid-ann');
    good(await C['ann']!.call('create', { lib: NEW_LIB }));
    const keysOf = async (who: string): Promise<Answer> => C[who]!.call('keys', { lib: NEW_LIB });

    const first = good(await keysOf('ann'));
    eq(Object.keys(first).sort(), ['keyGen', 'keys', 'lib']);
    strictEqual(first.lib, NEW_LIB);
    strictEqual(first.keyGen, 0);
    strictEqual(first.keys.length, 1);
    eq(Object.keys(first.keys[0]).sort(), ['gen', 'k']);
    strictEqual(first.keys[0].gen, 0);
    strictEqual(first.keys[0].k.length, 44);
    strictEqual(Buffer.from(first.keys[0].k, 'base64').length, 32);

    await invite(pad26('inva'), 'editor', 'uid-ann', {}, NEW_LIB);
    good(await C['bob']!.call('join', { lib: NEW_LIB, invite: pad26('inva'), secret: SECRET }));
    eq(good(await keysOf('bob')), first, 'a new member gets the same keys');

    good(await C['ann']!.call('remove', { lib: NEW_LIB, member: 'uid-bob' }));
    const after = good(await keysOf('ann'));
    strictEqual(after.keyGen, 1);
    eq(after.keys.map((k: any) => k.gen), [0, 1]);
    strictEqual(after.keys[0].k, first.keys[0].k);
    ok(after.keys[1].k !== after.keys[0].k);
    fail(await keysOf('bob'), 'permission-denied', 'NOT_MEMBER');
    eq(good(await C['ann']!.call('remove', { lib: NEW_LIB, member: 'uid-bob' })), { member: 'uid-bob', removed: false, keyGen: 1 });
    eq(good(await keysOf('ann')), after);
  });

  it('S4 op keys: invalid-argument, unauthenticated, permission-denied, failed-precondition', async () => {
    await clearAll();
    await seed();
    const ann = await client('uid-admin');
    const nobody = await client('uid-nobody');
    const anon = await client(null);
    const anonymous = await client('anonymous');
    const viewer = await client('uid-viewer');

    const seen = good(await viewer.call('keys', { lib: L }));
    eq(seen.keys.map((k: any) => k.gen), [0, 1]);
    strictEqual(Buffer.from(seen.keys[1].k, 'base64').toString('hex'), libKey(1).toString('hex'));

    fail(await ann.call('keys', { lib: 'short' }), 'invalid-argument', 'BAD_REQUEST');
    fail(await ann.call('keys', {}), 'invalid-argument', 'BAD_REQUEST');
    fail(await anon.call('keys', { lib: L }), 'unauthenticated', 'UNAUTHENTICATED');
    fail(await anonymous.call('keys', { lib: L }), 'unauthenticated', 'UNAUTHENTICATED');
    fail(await nobody.call('keys', { lib: L }), 'permission-denied', 'NOT_MEMBER');

    // a damaged key document: the wrap of another library
    await db.doc(P.key(1, L)).set((await db.doc(P.key(0, L2)).get()).data()!);
    fail(await ann.call('keys', { lib: L }), 'failed-precondition', 'KEY_UNAVAILABLE');
  });

  it('S5 no valid token, and a function that is not there', async () => {
    const r = await fetch(`${FUNCTIONS_URL}/rl`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer not-a-token' },
      body: JSON.stringify({ data: { op: 'keys', lib: L } }),
    });
    strictEqual(r.status, 401);
    strictEqual(((await r.json()) as { error: { status: string } }).error.status, 'UNAUTHENTICATED');

    const ann = await client('uid-ann');
    const old = await ann.call('keys', { lib: L }, 'rlApi');
    ok(!old.ok);
    strictEqual(old.code, 'not-found');
    eq(old.details, undefined);
  });

  it('S6 the dev seed script gives a creator code that create accepts', async () => {
    await clearAll();
    const { execFileSync } = await import('node:child_process');
    const out = execFileSync(process.execPath, ['scripts/seed.mjs', 'creator-code'], { encoding: 'utf8' }).trim();
    ok(/^[a-z2-7]{26}$/.test(out), out);
    const dee = await client('uid-dee');
    eq(good(await dee.call('create', { lib: NEW_LIB2, code: out })), { lib: NEW_LIB2, role: 'admin', keyGen: 0, created: true });
    fail(await (await client('uid-cy')).call('create', { lib: pad26('other'), code: out }), 'failed-precondition', 'CREATOR_CODE_INVALID');
  });
});
