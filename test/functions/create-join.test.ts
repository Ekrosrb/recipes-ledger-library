// C1-C8 create and J1-J8 join (spec §7).
import { deepStrictEqual as eq, ok, strictEqual } from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  allowed, call, clientDb, CODE, data, db, DEV, errorOf, getDoc, headOf, has, INVITE, INVITE2, invite, L, L2, members,
  NEW_LIB, NEW_LIB2, P, plain, pushTo, renameSelf, reseed, SECRET, sealed, setCreator, setCreatorCode, tree, U, doc, setDoc, updateDoc,
} from './support.ts';
import { Timestamp } from '../../functions/testing/admin.ts';
import { inviteData } from '../rules/seed.ts';
import { codeHash } from '../../functions/src/codes.ts';

reseed();

const create = (as: string, lib = NEW_LIB, code?: string) => call('/v1/libraries', code ? { lib, code } : { lib }, { as });
const join = (as: string, lib = L, inv = INVITE, secret = SECRET) => call('/v1/join', { lib, invite: inv, secret }, { as });

describe('Create', () => {
  it('C1 creator creates: head, member and key 0 exactly as written', async () => {
    await setCreator(U.C);
    const r = await create(U.C);
    strictEqual(r.status, 200);
    eq(r.body, { lib: NEW_LIB, role: 'admin', keyGen: 0, created: true });
    eq(plain(await data(P.lib(NEW_LIB))), {
      v: 1, devices: {}, w: null, keyGen: 0, membersV: 1, meta: null, fmt: 1, minApp: 20000, createdAt: 'TS', createdBy: U.C,
    });
    eq(plain(await data(P.member(U.C, NEW_LIB))), { uid: U.C, role: 'admin', name: null, joinedAt: 'TS' });
    eq(plain(await data(P.key(0, NEW_LIB))), { w: 'bytes65', kekVersion: 0, at: 'TS' });
    eq((await tree(NEW_LIB)).length, 3);
  });

  it('C2 same call again: created false, nothing written', async () => {
    await setCreator(U.C);
    await create(U.C);
    const before = await data(P.lib(NEW_LIB));
    const paths = await tree(NEW_LIB);
    const r = await create(U.C);
    eq(r.body, { lib: NEW_LIB, role: 'admin', keyGen: 0, created: false });
    eq(await data(P.lib(NEW_LIB)), before);
    eq(await tree(NEW_LIB), paths);
  });

  it('C3 id taken by another uid, or being deleted: LIBRARY_EXISTS', async () => {
    await setCreator(U.C);
    let r = await create(U.C, L);
    strictEqual(r.status, 409);
    strictEqual(errorOf(r).code, 'LIBRARY_EXISTS');
    await db.doc(P.lib(NEW_LIB)).set({ v: 2, createdBy: U.C, keyGen: 0, deleting: { by: U.C, at: Timestamp.now() } });
    r = await create(U.C, NEW_LIB);
    strictEqual(r.status, 409);
    strictEqual(errorOf(r).code, 'LIBRARY_EXISTS');
  });

  it('C4 no creator and no code: NOT_ALLOWED, nothing written', async () => {
    const r = await create(U.C);
    strictEqual(r.status, 403);
    strictEqual(errorOf(r).code, 'NOT_ALLOWED');
    eq(await tree(NEW_LIB), []);
    ok(!(await has(`creators/${U.C}`)));
  });

  it('C5 valid code: library created, creator added, code used up', async () => {
    await setCreatorCode(CODE);
    const r = await create(U.C, NEW_LIB, CODE);
    strictEqual(r.status, 200);
    eq((r.body as { created: boolean }).created, true);
    ok(await has(`creators/${U.C}`));
    ok(!(await has(`creatorCodes/${codeHash(CODE)}`)));
    eq((await tree(NEW_LIB)).length, 3);
    // as a creator now, the next library needs no code
    strictEqual((await create(U.C, NEW_LIB2)).status, 200);
  });

  it('C6 expired, used or unknown code: CREATOR_CODE_INVALID, nothing written', async () => {
    await setCreatorCode(CODE, -1000);
    for (const code of [CODE, 'zzzzzzzzzzzzzzzzzzzzzzzzzz'.replace(/z/g, 'a')]) {
      const r = await create(U.C, NEW_LIB, code);
      strictEqual(r.status, 410);
      strictEqual(errorOf(r).code, 'CREATOR_CODE_INVALID');
    }
    eq(await tree(NEW_LIB), []);
    ok(!(await has(`creators/${U.C}`)));
    ok(await has(`creatorCodes/${codeHash(CODE)}`));
    const bad = await call('/v1/libraries', { lib: NEW_LIB, code: 'short' }, { as: U.C });
    strictEqual(bad.status, 400);
  });

  it('C7 two uids race with one code: one library, one 410', async () => {
    await setCreatorCode(CODE);
    const [x, y] = await Promise.all([create(U.C, NEW_LIB, CODE), create(U.N, NEW_LIB2, CODE)]);
    eq([x.status, y.status].sort(), [200, 410]);
    const made = [(await tree(NEW_LIB)).length, (await tree(NEW_LIB2)).length].sort();
    eq(made, [0, 3]);
    ok(!(await has(`creatorCodes/${codeHash(CODE)}`)));
  });

  it('C8 rules accept what create wrote: admin reads, sets meta, renames self, invites; editor pushes', async () => {
    await setCreator(U.C);
    await create(U.C);
    const admin = await clientDb(U.C);
    ok(await allowed(getDoc(doc(admin, P.lib(NEW_LIB)))));

    ok(await allowed(updateDoc(doc(admin, P.lib(NEW_LIB)), { v: 2, meta: sealed(60) })));
    ok(await allowed(renameSelf(admin, U.C, NEW_LIB, 3, 2)));
    ok(await allowed(setDoc(doc(admin, P.invite(INVITE, NEW_LIB)), inviteData({ createdBy: U.C, secretHash: codeHash(SECRET) }))));

    const j = await call('/v1/join', { lib: NEW_LIB, invite: INVITE, secret: SECRET }, { as: U.E });
    strictEqual(j.status, 200);
    const h = await headOf(NEW_LIB);
    const editor = await clientDb(U.E);
    ok(await allowed(pushTo(editor, U.E, NEW_LIB, DEV.e, 1, h.v + 1)));
  });
});

describe('Join', () => {
  it('J1 valid invite: member with the invite role, invite gone, counters up', async () => {
    const r = await join(U.N);
    strictEqual(r.status, 200);
    eq(r.body, { lib: L, role: 'viewer', keyGen: 1, joined: true });
    eq(plain(await data(P.member(U.N))), { uid: U.N, role: 'viewer', name: null, joinedAt: 'TS' });
    ok(!(await has(P.invite())));
    const h = await headOf();
    strictEqual(h.v, 6);
    strictEqual(h.membersV, 4);
  });

  it('J2 same call again: joined false, same role', async () => {
    await join(U.N);
    const r = await join(U.N);
    strictEqual(r.status, 200);
    eq(r.body, { lib: L, role: 'viewer', keyGen: 1, joined: false });
    strictEqual((await headOf()).v, 6);
  });

  it('J3 a member using another invite keeps the role and the invite stays', async () => {
    const r = await join(U.E);
    eq(r.body, { lib: L, role: 'editor', keyGen: 1, joined: false });
    ok(await has(P.invite()));
    eq((await members())[U.E], 'editor');
    strictEqual((await headOf()).v, 5);
  });

  it('J4 wrong secret, expired, unknown id, invite of another library: 410 and the invite stays', async () => {
    await invite(INVITE2, 'editor', U.A, { expiresAt: Timestamp.fromMillis(Date.now() - 1000) });
    await invite('c'.repeat(26), 'viewer', U.N, {}, L2);
    const cases: Array<[string, string, string]> = [
      ['wrong secret', INVITE, 'a'.repeat(26)],
      ['expired', INVITE2, SECRET],
      ['unknown', 'b'.repeat(26), SECRET],
      ['id of another library', 'c'.repeat(26), SECRET],
    ];
    for (const [name, inv, secret] of cases) {
      const r = await join(U.C, L, inv, secret);
      strictEqual(r.status, 410, name);
      strictEqual(errorOf(r).code, 'INVITE_INVALID', name);
    }
    ok(await has(P.invite()));
    ok(await has(P.invite(INVITE2)));
    ok(await has(P.invite('c'.repeat(26), L2)));
    ok(!Object.hasOwn(await members(), U.C));
    strictEqual((await headOf()).v, 5);
  });

  it('J5 two uids race for one invite: one 200, one 410', async () => {
    const [x, y] = await Promise.all([join(U.N), join(U.C)]);
    eq([x.status, y.status].sort(), [200, 410]);
    const m = await members();
    strictEqual([U.N, U.C].filter((u) => Object.hasOwn(m, u)).length, 1);
    ok(!(await has(P.invite())));
  });

  it('J6 library deleting or gone: 410', async () => {
    let r = await call('/v1/join', { lib: NEW_LIB, invite: INVITE, secret: SECRET }, { as: U.N });
    strictEqual(r.status, 410);
    await db.doc(P.lib()).update({ deleting: { by: U.A, at: Timestamp.now() } });
    r = await join(U.N);
    strictEqual(r.status, 410);
    ok(await has(P.invite()));
  });

  it('J7 a removed uid joins again with a new invite; old devices keep uid and erasedAt', async () => {
    const erasedAt = Timestamp.fromMillis(Date.now() - 86_400_000);
    await db.doc(P.device(DEV.r)).update({ erasedAt });
    const r = await join(U.R);
    strictEqual(r.status, 200);
    eq(plain(await data(P.member(U.R))), { uid: U.R, role: 'viewer', name: null, joinedAt: 'TS' });
    const dev = await data(P.device(DEV.r));
    strictEqual(dev?.['uid'], U.R);
    ok((dev?.['erasedAt'] as Timestamp).isEqual(erasedAt));
  });

  it('J8 rules after join: viewer reads, cannot push; editor pushes; both rename themselves', async () => {
    await invite(INVITE2, 'editor', U.A);
    strictEqual((await join(U.N)).status, 200);
    strictEqual((await join(U.R, L, INVITE2)).status, 200);
    const viewer = await clientDb(U.N);
    const editor = await clientDb(U.R);
    ok(await allowed(getDoc(doc(viewer, P.lib()))));
    let h = await headOf();
    ok(!(await allowed(pushTo(viewer, U.N, L, DEV.n, 1, h.v + 1))));
    ok(await allowed(pushTo(editor, U.R, L, DEV.n2, 1, h.v + 1)));
    h = await headOf();
    ok(await allowed(renameSelf(viewer, U.N, L, h.v + 1, h.membersV + 1)));
    h = await headOf();
    ok(await allowed(renameSelf(editor, U.R, L, h.v + 1, h.membersV + 1)));
  });
});
