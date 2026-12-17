// R1-R7 role, M1-M8 remove, X3 forced retry (spec §7).
import { deepStrictEqual as eq, ok, strictEqual } from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Timestamp } from '../../../functions/testing/admin.ts';
import {
  allowed, authUserExists, call, clearAll, clientDb, data, db, DEV, doc, errorOf, getDoc, getDocs, collection, has, headOf, keyDocs, L, makeDeps,
  makeLib, members, P, pad26, pushTo, reseed, seed, setCreator, setDoc, tree, U,
} from './support.ts';
import { inviteData } from '../rules/seed.ts';
import { googleToken } from './google.ts';

reseed({ a2: true });

const role = (as: string, member: string, to: string) => call('role', { lib: L, member, role: to }, { as });
const remove = (as: string, member: string) => call('remove', { lib: L, member }, { as });

describe('Role', () => {
  it('R1 admin changes a role: counters up, key generation unchanged', async () => {
    const r = await role(U.A, U.E, 'viewer');
    strictEqual(r.status, 200);
    eq(r.body, { member: U.E, role: 'viewer', changed: true });
    eq((await members())[U.E], 'viewer');
    eq(await headOf().then((h) => [h.v, h.membersV, h.keyGen]), [6, 4, 1]);
    eq(await keyDocs(), ['0', '1']);
  });

  it('R2 same role again: changed false, no write', async () => {
    const before = await data(P.lib());
    const r = await role(U.A, U.E, 'editor');
    eq(r.body, { member: U.E, role: 'editor', changed: false });
    eq(await data(P.lib()), before);
  });

  it('R3 editor, viewer and non-member are refused', async () => {
    for (const who of [U.E, U.V]) {
      const r = await role(who, U.V, 'admin');
      strictEqual(r.status, 403);
      strictEqual(errorOf(r).code, 'NOT_ALLOWED');
    }
    const n = await role(U.N, U.V, 'admin');
    strictEqual(n.status, 403);
    strictEqual(errorOf(n).code, 'NOT_MEMBER');
    eq((await members())[U.V], 'viewer');
    strictEqual((await headOf()).v, 5);
  });

  it('R4 target is not a member: MEMBER_GONE', async () => {
    const r = await role(U.A, U.N, 'viewer');
    strictEqual(r.status, 404);
    strictEqual(errorOf(r).code, 'MEMBER_GONE');
  });

  it('R5 the only admin cannot demote themselves: LAST_ADMIN', async () => {
    await db.doc(P.member(U.A2)).delete();
    const r = await role(U.A, U.A, 'editor');
    strictEqual(r.status, 409);
    strictEqual(errorOf(r).code, 'LAST_ADMIN');
    eq((await members())[U.A], 'admin');
  });

  it('R6 two admins demote each other at once: one wins, one admin is left', async () => {
    const [x, y] = await Promise.all([role(U.A, U.A2, 'editor'), role(U.A2, U.A, 'editor')]);
    eq([x.status, y.status].sort(), [200, 403]);
    eq(Object.values(await members()).filter((r) => r === 'admin').length, 1);
    strictEqual((await headOf()).v, 6);
  });

  it('R7 promote a viewer, then the old admin steps down', async () => {
    await db.doc(P.member(U.A2)).delete();
    strictEqual((await role(U.A, U.V, 'admin')).status, 200);
    strictEqual((await role(U.A, U.A, 'viewer')).status, 200);
    eq(await members(), { [U.A]: 'viewer', [U.E]: 'editor', [U.E2]: 'editor', [U.V]: 'admin' });
  });
});

describe('Remove', () => {
  it('M1 admin removes an editor: member gone, devices erased, invites gone, new key', async () => {
    const r = await remove(U.A, U.E);
    strictEqual(r.status, 200);
    eq(r.body, { member: U.E, removed: true, keyGen: 2, account: 'deleted' });
    ok(!(await has(P.member(U.E))));
    const dev = await data(P.device(DEV.e));
    strictEqual(dev?.['uid'], U.E);
    ok(dev?.['erasedAt'] instanceof Timestamp);
    ok(!(await data(P.device(DEV.e2)))?.['erasedAt'], 'other devices untouched');
    ok(!(await has(P.invite('einvite'.padEnd(26, 'a')))), 'their invite is gone');
    ok(await has(P.invite()), 'an invite of another admin stays');
    eq(await keyDocs(), ['0', '1', '2']);
    eq(await headOf().then((h) => [h.v, h.membersV, h.keyGen]), [6, 4, 2]);
    ok(await has(P.chunk(DEV.e, 1)), 'their chunks stay');
  });

  it('M2 same call again: removed false, no second key generation', async () => {
    await remove(U.A, U.E);
    const before = await data(P.lib());
    const r = await remove(U.A, U.E);
    strictEqual(r.status, 200);
    eq(r.body, { member: U.E, removed: false, keyGen: 2 });
    eq(await keyDocs(), ['0', '1', '2']);
    eq(await data(P.lib()), before);
  });

  it('M3 admin removes self: NOT_ALLOWED', async () => {
    const r = await remove(U.A, U.A);
    strictEqual(r.status, 403);
    strictEqual(errorOf(r).code, 'NOT_ALLOWED');
  });

  it('M4 editor removes a viewer: NOT_ALLOWED', async () => {
    const r = await remove(U.E, U.V);
    strictEqual(r.status, 403);
    strictEqual(errorOf(r).code, 'NOT_ALLOWED');
    ok(await has(P.member(U.V)));
  });

  it('M5 admin removes another admin', async () => {
    const r = await remove(U.A, U.A2);
    strictEqual(r.status, 200);
    eq((await members())[U.A], 'admin');
    ok(!(await has(P.member(U.A2))));
  });

  it('M6 rules after removal: no read, no push, no invite', async () => {
    await remove(U.A, U.E);
    const e = await clientDb(U.E);
    ok(!(await allowed(getDoc(doc(e, P.lib())))));
    ok(!(await allowed(pushTo(e, U.E, L, DEV.e, 3, 6))));
    ok(!(await allowed(setDoc(doc(e, P.invite('f'.repeat(26))), inviteData({ createdBy: U.E })))));
    ok(!(await allowed(getDocs(collection(e, `libraries/${L}/members`)))));
  });

  it('M7 two removes of the same member at once: one rotation', async () => {
    const [x, y] = await Promise.all([remove(U.A, U.E), remove(U.A2, U.E)]);
    eq([x.status, y.status], [200, 200]);
    eq([(x.body as { removed: boolean }).removed, (y.body as { removed: boolean }).removed].sort(), [false, true]);
    eq(await keyDocs(), ['0', '1', '2']);
    strictEqual((await headOf()).keyGen, 2);
  });

  it('M8 removal racing the member\'s own push: v moves by one per write, device counter matches chunks', async () => {
    const e = await clientDb(U.E);
    for (let round = 0; round < 4; round++) {
      await clearAll();
      await seed({ a2: true });
      const pushed = allowed(pushTo(e, U.E, L, DEV.e, 3, 6));
      const removed = remove(U.A, U.E);
      const [wasPushed, r] = await Promise.all([pushed, removed]);
      strictEqual(r.status, 200);
      const h = await headOf();
      strictEqual(h.v, wasPushed ? 7 : 6, `round ${round}`);
      const chunks = (await db.collection(`libraries/${L}/devices/${DEV.e}/chunks`).get()).size;
      strictEqual(h.devices[DEV.e], chunks);
      strictEqual(wasPushed, chunks === 3);
    }
  });
});

describe('X3 retry inside remove', () => {
  it('a transaction that runs twice leaves keyGen + 1 key documents', async () => {
    let runs = 0;
    const deps = makeDeps({
      hook: (name) => {
        if (name !== 'remove:written') return;
        // after the key and head writes are queued: the SDK drops them and runs the transaction again
        if (++runs === 1) throw Object.assign(new Error('forced'), { code: 10 });
      },
    });
    const r = await call('remove', { lib: L, member: U.E }, { as: U.A, deps });
    strictEqual(r.status, 200);
    strictEqual(runs, 2);
    eq(r.body, { member: U.E, removed: true, keyGen: 2, account: 'deleted' });
    eq(await keyDocs(), ['0', '1', '2']);
    eq(await headOf().then((h) => [h.v, h.membersV, h.keyGen]), [6, 4, 2]);
  });

  it('attempts used up: 503 UNAVAILABLE and nothing written', async () => {
    const deps = makeDeps({
      hook: (name) => {
        if (name === 'remove:written') throw Object.assign(new Error('forced'), { code: 10 });
      },
    });
    const before = await tree();
    const r = await call('remove', { lib: L, member: U.E }, { as: U.A, deps });
    strictEqual(r.status, 503);
    strictEqual(errorOf(r).code, 'UNAVAILABLE');
    eq(await tree(), before);
    eq(await keyDocs(), ['0', '1']);
  });
});

describe('Remove and the Auth record (D40 Q15)', () => {
  it('M9 nothing is left: the Auth user is deleted', async () => {
    ok(await authUserExists(U.E));
    const r = await remove(U.A, U.E);
    eq(r.body, { member: U.E, removed: true, keyGen: 2, account: 'deleted' });
    ok(!(await authUserExists(U.E)));
  });

  it('M10 a member of another library of the storage: kept', async () => {
    await makeLib(pad26('x1'), { [U.A]: 'admin', [U.E]: 'viewer' });
    const r = await remove(U.A, U.E);
    eq(r.body, { member: U.E, removed: true, keyGen: 2, account: 'kept' });
    ok(await authUserExists(U.E));
  });

  it('M11 a creator: kept', async () => {
    await setCreator(U.E);
    const r = await remove(U.A, U.E);
    eq(r.body, { member: U.E, removed: true, keyGen: 2, account: 'kept' });
    ok(await authUserExists(U.E));
  });

  it('M12 the same call again: removed false, no account field', async () => {
    await remove(U.A, U.E);
    const r = await remove(U.A, U.E);
    eq(r.body, { member: U.E, removed: false, keyGen: 2 });
    ok(!(await authUserExists(U.E)));
  });

  it('M13 the Auth user is already gone: still deleted, no error', async () => {
    await call('meDelete', { all: true }, { as: U.E });
    ok(!(await authUserExists(U.E)));
    await db.doc(P.member(U.E)).set({ uid: U.E, role: 'editor', name: null, joinedAt: Timestamp.now() });
    const r = await remove(U.A, U.E);
    strictEqual((r.body as { account: string }).account, 'deleted');
  });

  it('U6 a re-invite after the account went: signing in again gives the same uid', async () => {
    const g = googleToken();
    const first = await call('session', { idToken: g.idToken, salt: g.salt }, { as: null });
    const { token, uid } = first.body as { token: string; uid: string };
    await signIn(token);
    ok(await authUserExists(uid));
    await db.doc(P.member(uid)).set({ uid, role: 'editor', name: null, joinedAt: Timestamp.now() });
    eq((await remove(U.A, uid)).body, { member: uid, removed: true, keyGen: 2, account: 'deleted' });
    ok(!(await authUserExists(uid)));
    const again = await call('session', { idToken: g.idToken, salt: g.salt }, { as: null });
    strictEqual((again.body as { uid: string }).uid, uid);
    strictEqual(await signIn((again.body as { token: string }).token), uid);
    ok(await authUserExists(uid));
  });
});

async function signIn(token: string): Promise<string> {
  const r = await fetch(`http://${process.env['FIREBASE_AUTH_EMULATOR_HOST']}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=demo`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token, returnSecureToken: true }),
  });
  if (!r.ok) throw new Error(`signInWithCustomToken: ${r.status}`);
  const { idToken } = (await r.json()) as { idToken: string };
  return (JSON.parse(Buffer.from(idToken.split('.')[1]!, 'base64url').toString('utf8')) as { user_id: string }).user_id;
}
