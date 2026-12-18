// M1-M6 op mine: the libraries the caller is in.
import { deepStrictEqual as eq, ok, strictEqual } from 'node:assert/strict';
import { describe, it } from 'node:test';
import { call, db, L, L2, makeDeps, makeLib, P, pad26, reseed, U } from './support.ts';

reseed({ a2: true });

const mine = (as: string | null, deps = makeDeps()) => call('mine', {}, { as, deps });

describe('Mine', () => {
  it('M1 a member of two libraries gets both, sorted, with the own role', async () => {
    await makeLib(L2, { [U.A]: 'viewer' }, {});
    const r = await mine(U.A);
    strictEqual(r.status, 200);
    eq(r.body, { libs: [{ lib: L, role: 'admin' }, { lib: L2, role: 'viewer' }] });
  });

  it('M2 a removed member no longer finds the library', async () => {
    await db.doc(P.member(U.E)).delete();
    eq((await mine(U.E)).body, { libs: [] });
  });

  it('M3 a library that is being deleted is left out', async () => {
    const other = pad26('other');
    await makeLib(other, { [U.E]: 'editor' });
    await db.doc(P.lib(other)).update({ deleting: { by: U.A } });
    eq((await mine(U.E)).body, { libs: [{ lib: L, role: 'editor' }] });
  });

  it('M4 a stranger gets an empty list, also with no sign-in record of a library', async () => {
    const r = await mine(U.R);
    strictEqual(r.status, 200);
    eq(r.body, { libs: [] });
  });

  it('M5 only the caller: no other uid, name, key or count in the answer', async () => {
    const text = JSON.stringify((await mine(U.E)).body);
    eq(Object.keys(JSON.parse(text)), ['libs']);
    for (const s of [U.A, U.E2, U.V, 'name', 'key', 'w"']) ok(!text.includes(s), s);
    eq(Object.keys(JSON.parse(text).libs[0]).sort(), ['lib', 'role']);
  });

  it('M6 needs a sign-in; the log line has 4 characters of the uid and no library list', async () => {
    strictEqual((await mine(null)).rpc, 'unauthenticated');
    const d = makeDeps();
    await mine(U.A, d);
    eq(d.logs.length, 1);
    eq(d.logs[0]!['op'], 'mine');
    eq(d.logs[0]!['u'], U.A.slice(0, 4));
    ok(!JSON.stringify(d.logs).includes(U.A));
    ok(!('l' in d.logs[0]!));
  });
});
