// D1-D7 delete my data, L1-L8 delete library (spec §7).
import { deepStrictEqual as eq, ok, strictEqual } from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Timestamp } from '../../functions/testing/admin.ts';
import {
  allowed, authUserExists, call, clearAll, clientDb, data, db, DEV, doc, errorOf, getDoc, has, INVITE, keyDocs, L, L2, makeDeps, makeLib, members,
  P, pad26, pushTo, reseed, seed, setCreator, setDoc, token, tree, U,
} from './support.ts';
import { inviteData } from '../rules/seed.ts';

reseed({ a2: true });

const leave = (as: string, lib = L, deps = makeDeps()) => call('/v1/me/delete', { lib }, { as, deps });
const leaveAll = (as: string, deps = makeDeps()) => call('/v1/me/delete', { all: true }, { as, deps });
const del = (as: string, lib = L, deps = makeDeps()) => call('/v1/libraries/delete', { lib }, { as, deps });

describe('Delete my data', () => {
  it('D1 an editor leaves: erased like a removal, result left', async () => {
    const r = await leave(U.E);
    strictEqual(r.status, 200);
    eq(r.body, { libs: [{ lib: L, result: 'left', keyGen: 2 }] });
    ok(!(await has(P.member(U.E))));
    ok((await data(P.device(DEV.e)))?.['erasedAt'] instanceof Timestamp);
    strictEqual((await data(P.device(DEV.e)))?.['uid'], U.E);
    ok(!(await has(P.invite(pad26('einvite')))));
    eq(await keyDocs(), ['0', '1', '2']);
    ok((await has(P.chunk(DEV.e, 1))));
  });

  it('D2 the only admin with other members: SOLE_ADMIN, nothing changed', async () => {
    await db.doc(P.member(U.A2)).delete();
    const before = await tree();
    const r = await leave(U.A);
    strictEqual(r.status, 409);
    eq(r.body, { error: { code: 'SOLE_ADMIN', libs: [L] } });
    eq(await tree(), before);
    strictEqual((await data(P.lib()))?.['v'], 5);
  });

  it('D2b one of two admins may leave', async () => {
    const r = await leave(U.A);
    strictEqual(r.status, 200);
    eq(Object.keys(await members()).includes(U.A), false);
  });

  it('D3 the only member leaves: the library is deleted', async () => {
    const r = await leave(U.N, L2);
    strictEqual(r.status, 200);
    eq(r.body, { libs: [{ lib: L2, result: 'deleted' }] });
    eq(await tree(L2), []);
  });

  it('D4 all, over three libraries: left, left, deleted; creator and Auth user gone', async () => {
    await makeLib(pad26('x1'), { [U.A]: 'admin', [U.E]: 'editor' });
    await makeLib(pad26('x2'), { [U.E]: 'admin' });
    await setCreator(U.E);
    ok(await authUserExists(U.E));
    const r = await leaveAll(U.E);
    strictEqual(r.status, 200);
    eq(r.body, {
      libs: [
        { lib: L, result: 'left', keyGen: 2 },
        { lib: pad26('x1'), result: 'left', keyGen: 1 },
        { lib: pad26('x2'), result: 'deleted' },
      ].sort((a, b) => (a.lib < b.lib ? -1 : 1)),
      account: 'deleted',
    });
    eq(await tree(pad26('x2')), []);
    ok(!Object.hasOwn(await members(), U.E));
    ok(!Object.hasOwn(await members(pad26('x1')), U.E));
    ok(!(await has(`creators/${U.E}`)));
    ok(!(await authUserExists(U.E)));
    eq(await keyDocs(pad26('x1')), ['0', '1']);
  });

  it('D5 all with one sole-admin library: 409 with that library, no library changed', async () => {
    await makeLib(pad26('x1'), { [U.E]: 'admin', [U.V]: 'viewer' });
    const before = [await tree(), await tree(pad26('x1'))];
    const r = await leaveAll(U.E);
    strictEqual(r.status, 409);
    eq(r.body, { error: { code: 'SOLE_ADMIN', libs: [pad26('x1')] } });
    eq([await tree(), await tree(pad26('x1'))], before);
    ok(await authUserExists(U.E));
    ok(await has(P.member(U.E)));
  });

  it('D6 all again with the old token: every library is notMember, account deleted', async () => {
    strictEqual((await leaveAll(U.E)).status, 200);
    ok(!(await authUserExists(U.E)));
    // The emulator looks the user up on every token check, production does not (token valid up to an hour).
    // So this call takes the claims straight from the token.
    const old = makeDeps();
    old.auth = {
      ...old.auth,
      verify: async (t) => {
        const p = JSON.parse(Buffer.from(t.split('.')[1]!, 'base64url').toString());
        return { uid: p.user_id, provider: p.firebase.sign_in_provider };
      },
    };
    const r = await call('/v1/me/delete', { all: true }, { token: token(U.E), deps: old });
    strictEqual(r.status, 200);
    eq(r.body, { libs: [], account: 'deleted' });
    const one = await call('/v1/me/delete', { lib: L }, { token: token(U.E), deps: old });
    eq(one.body, { libs: [{ lib: L, result: 'notMember' }] });
  });

  it('D7 a non-member leaves: notMember', async () => {
    const r = await leave(U.N);
    strictEqual(r.status, 200);
    eq(r.body, { libs: [{ lib: L, result: 'notMember' }] });
    const gone = await leave(U.N, pad26('nolib'));
    eq(gone.body, { libs: [{ lib: pad26('nolib'), result: 'notMember' }] });
  });

  it('D8 bad bodies: all must be true, lib and all not together', async () => {
    for (const body of [{}, { all: false }, { all: 'yes' }, { all: true, lib: L }, { lib: 'x' }]) {
      const r = await call('/v1/me/delete', body, { as: U.E });
      strictEqual(r.status, 400, JSON.stringify(body));
    }
  });

  it('D9 a delete the caller started and did not finish is finished by "all"', async () => {
    const crash = makeDeps({ hook: (n) => { if (n === 'delete:2') throw new Error('crash'); } });
    await makeLib(pad26('x2'), { [U.E]: 'admin' });
    strictEqual((await leave(U.E, pad26('x2'), crash)).status, 500);
    ok(await has(P.lib(pad26('x2'))));
    strictEqual((await data(P.lib(pad26('x2'))))?.['deleting'] !== undefined, true);
    const r = await leaveAll(U.E);
    strictEqual(r.status, 200);
    eq(await tree(pad26('x2')), []);
  });
});

async function fatLibrary(): Promise<void> {
  const put = (p: string, d: Record<string, unknown>) => db.doc(p).set(d);
  for (const dev of [DEV.e, DEV.e2, DEV.r]) {
    for (let n = 3; n <= 5; n++) await put(P.chunk(dev, n), { ct: Buffer.alloc(10), gen: 0, from: `h${n}`, to: `h${n}`, n: 1, at: Timestamp.now() });
  }
  await put(P.blob('cd'.repeat(32)), { ct: Buffer.alloc(10), gen: 0, at: Timestamp.now() });
  await put(P.key(2), { w: Buffer.alloc(65), kekVersion: 0, at: Timestamp.now() });
}

describe('Delete library', () => {
  it('L1 admin deletes a full library: nothing is left', async () => {
    await fatLibrary();
    ok((await tree()).length > 25);
    const r = await del(U.A);
    strictEqual(r.status, 200);
    eq(r.body, { done: true });
    eq(await tree(), []);
    ok((await tree(L2)).length > 0, 'other libraries untouched');
  });

  it('L2 editor and non-member are refused', async () => {
    const before = await tree();
    const e = await del(U.E);
    strictEqual(e.status, 403);
    strictEqual(errorOf(e).code, 'NOT_ALLOWED');
    const n = await del(U.N);
    strictEqual(n.status, 403);
    strictEqual(errorOf(n).code, 'NOT_MEMBER');
    eq(await tree(), before);
  });

  it('L3 a crash after each step: the same caller calls again and it finishes', async () => {
    for (let step = 1; step <= 6; step++) {
      await clearAll();
      await seed({ a2: true });
      await fatLibrary();
      let thrown = false;
      const crash = makeDeps({ hook: (n) => { if (n === `delete:${step}` && !thrown) { thrown = true; throw new Error('crash'); } } });
      const first = await del(U.A, L, crash);
      strictEqual(first.status, 500, `step ${step}`);
      eq(errorOf(first).code, 'INTERNAL');
      const again = await del(U.A);
      strictEqual(again.status, 200, `step ${step}`);
      eq(again.body, { done: true });
      eq(await tree(), [], `step ${step}`);
    }
  });

  it('L4 budget 0: 202 until done, every call makes progress', async () => {
    await fatLibrary();
    const deps = makeDeps({ budgetMs: 0, pageSize: 2 });
    let left = (await tree()).length;
    let calls = 0;
    for (;;) {
      const r = await del(U.A, L, deps);
      calls++;
      ok(calls < 100, 'too many calls');
      const now = (await tree()).length;
      if (r.status === 200) break;
      strictEqual(r.status, 202);
      eq(r.body, { done: false });
      ok(now < left, `call ${calls} made no progress (${now} of ${left})`);
      left = now;
    }
    ok(calls > 5);
    eq(await tree(), []);
  });

  it('L5 a call after it is done: 200 done', async () => {
    await del(U.A);
    const r = await del(U.A);
    strictEqual(r.status, 200);
    eq(r.body, { done: true });
    const other = await del(U.N);
    eq(other.body, { done: true });
  });

  it('L6 another uid cannot continue a library that is being deleted', async () => {
    const crash = makeDeps({ hook: (n) => { if (n === 'delete:2') throw new Error('crash'); } });
    await del(U.A, L, crash);
    for (const who of [U.E, U.N, U.A2]) {
      const r = await del(who);
      strictEqual(r.status, 403, who);
      strictEqual(errorOf(r).code, 'NOT_MEMBER');
    }
    ok(await has(P.lib()));
    strictEqual((await del(U.A)).status, 200);
  });

  it('L7 after step 1 every client is out: no push, no invite, join is 410', async () => {
    const crash = makeDeps({ hook: (n) => { if (n === 'delete:1') throw new Error('crash'); } });
    await del(U.A, L, crash);
    const e = await clientDb(U.E);
    const a = await clientDb(U.A);
    ok(!(await allowed(pushTo(e, U.E, L, DEV.e, 3, 7))));
    ok(!(await allowed(getDoc(doc(e, P.lib())))));
    ok(!(await allowed(setDoc(doc(a, P.invite('g'.repeat(26))), inviteData({ createdBy: U.A })))));
    const j = await call('/v1/join', { lib: L, invite: INVITE, secret: pad26('secret') }, { as: U.N });
    strictEqual(j.status, 410);
    const c = await call('/v1/libraries', { lib: L }, { as: U.A });
    strictEqual(errorOf(c).code, 'LIBRARY_EXISTS');
  });

  it('L8 3,000 chunks finish in a few calls', async () => {
    const w = db.bulkWriter();
    for (let i = 0; i < 3000; i++) {
      void w.set(db.doc(P.chunk(DEV.e2, 10 + i)), { ct: Buffer.alloc(10), gen: 0, from: 'h', to: 'h', n: 1, at: Timestamp.now() });
    }
    await w.close();
    const started = Date.now();
    let calls = 0;
    for (;;) {
      calls++;
      const r = await del(U.A, L, makeDeps({ budgetMs: 5_000 }));
      if (r.status === 200) break;
      strictEqual(r.status, 202);
      ok(calls < 20);
    }
    console.log(`L8: 3,000 chunks deleted in ${calls} call(s), ${Date.now() - started} ms`);
    eq(await tree(), []);
  });
});

