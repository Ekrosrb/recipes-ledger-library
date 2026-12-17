// Op keys, key creation, rotation, races and restore (D35 §14): K1-K7, C1-C3, J1, RT1-RT7, CC1-CC4, DL1, E13a.
import { deepStrictEqual as eq, notDeepStrictEqual as neq, ok, strictEqual } from 'node:assert/strict';
import { describe, it } from 'node:test';
import { open } from '../../../functions/src/crypto/wire-v1.ts';
import { deleteApp, getFirestore, initializeApp, Timestamp } from '../../../functions/testing/admin.ts';
import {
  allowed, call, clearAll, clientDb, data, db, DEV, errorOf, has, headOf, INVITE, keyDocs, KEK_PAYLOAD, L, L2, libKey, makeDeps, makeLib,
  members, NEW_LIB, NEW_LIB2, openStored, P, pad26, pushTo, reseed, SECRET, sealedChunk, seed, setCreator, setCreatorCode, CODE,
  TEST_FP, tree, U, wrapFor, type Res,
} from './support.ts';
import type { Deps } from '../../../functions/src/deps.ts';

reseed({ a2: true });

const b64 = (g: number): string => libKey(g).toString('base64');
const keysOf = (as: string | null, lib = L, deps?: Deps): Promise<Res> => call('keys', { lib }, { as, ...(deps ? { deps } : {}) });
const remove = (as: string, member: string, deps?: Deps): Promise<Res> => call('remove', { lib: L, member }, { as, ...(deps ? { deps } : {}) });
const served = (r: Res): Array<{ gen: number; k: string }> => (r.body as { keys: Array<{ gen: number; k: string }> }).keys;
const gens = (r: Res): number[] => served(r).map((k) => k.gen);
const refused = (r: Res, rpc: string, code: string): void => {
  strictEqual(r.rpc, rpc, JSON.stringify(r.body));
  strictEqual(errorOf(r).code, code);
};

describe('Op keys', () => {
  it('K1 admin, editor and viewer get every generation, each key as seeded', async () => {
    for (const who of [U.A, U.E, U.V]) {
      const r = await keysOf(who);
      strictEqual(r.status, 200);
      eq(r.body, { lib: L, keyGen: 1, keys: [{ gen: 0, k: b64(0) }, { gen: 1, k: b64(1) }] });
    }
    for (const k of served(await keysOf(U.A))) strictEqual(k.k.length, 44);
  });

  it('K1 the result follows the head: a library with one key gives one', async () => {
    eq((await keysOf(U.N, L2)).body, { lib: L2, keyGen: 0, keys: [{ gen: 0, k: b64(0) }] });
  });

  it('K2 not a member, removed, library deleting or missing: NOT_MEMBER, and no key in the error', async () => {
    const all: Res[] = [await keysOf(U.N), await keysOf(U.R), await keysOf(U.A, pad26('nolib'))];
    await db.doc(P.lib()).update({ deleting: { by: U.A, at: Timestamp.now() } });
    all.push(await keysOf(U.A), await keysOf(U.E));
    for (const r of all) {
      refused(r, 'permission-denied', 'NOT_MEMBER');
      eq(r.body, { error: { code: 'NOT_MEMBER' } });
    }
  });

  it('K3 not signed in, other sign-in, bad data', async () => {
    refused(await keysOf(null), 'unauthenticated', 'UNAUTHENTICATED');
    refused(await call('keys', { lib: L }, { as: U.A, provider: 'anonymous' }), 'unauthenticated', 'UNAUTHENTICATED');
    for (const body of [{}, { lib: 'short' }, { lib: L.toUpperCase() }, { lib: 5 }, { lib: null }, { lib: [L] }]) {
      refused(await call('keys', body, { as: U.A }), 'invalid-argument', 'BAD_REQUEST');
    }
  });

  it('K4 the KEK is missing, malformed, other bytes of the same version, an unknown version, or not the one config/server names', async () => {
    const other = '77'.repeat(32);
    const fpOf = async (payload: string): Promise<string> => {
      const { run } = await import('../../../functions/src/keys/tool.ts');
      return JSON.parse(run('fp', JSON.stringify({ kek: payload })).stdout).kekFp;
    };
    const cases: Array<[string, string | undefined, string, (() => Promise<void>) | null]> = [
      ['missing', undefined, 'missing', null],
      ['empty', '', 'missing', null],
      ['malformed', 'kek1:1:xyz', 'malformed', null],
      ['a uid payload', 'uid1:' + other, 'malformed', null],
      ['same version, other bytes', `kek1:1:${other}`, 'mismatch', null],
      ['unknown version, config names it', `kek1:3:${other}`, 'unknownKek',
        async () => void (await db.doc('config/server').update({ kekFp: await fpOf(`kek1:3:${other}`) }))],
      ['unknown version, config does not', `kek1:3:${other}`, 'mismatch', null],
    ];
    for (const [name, payload, reason, prepare] of cases) {
      await clearAll();
      await seed({ a2: true });
      await prepare?.();
      const d = makeDeps({}, { kek: payload });
      const r = await keysOf(U.A, L, d);
      refused(r, 'failed-precondition', 'KEY_UNAVAILABLE');
      ok(
        d.logs.some((l) => l['reason'] === reason),
        `${name}: expected reason ${reason}, logs ${JSON.stringify(d.logs)}`,
      );
    }
  });

  it('K4 no kekFp in config/server yet: the check is skipped and keys work', async () => {
    await db.doc('config/server').set({ api: 1 });
    strictEqual((await keysOf(U.A)).status, 200);
  });

  it('K4 a Firestore failure while checking is UNAVAILABLE, not a setup problem', async () => {
    const d = makeDeps();
    const doc = d.db.doc.bind(d.db);
    d.db.doc = ((p: string) => {
      if (p === 'config/server') throw Object.assign(new Error('down'), { code: 14 });
      return doc(p);
    }) as typeof d.db.doc;
    try {
      refused(await keysOf(U.A, L, d), 'unavailable', 'UNAVAILABLE');
    } finally {
      d.db.doc = doc; // the Firestore object is shared by every test
    }
  });

  it('K5 a missing key, a wrap of another library, a wrap of another generation', async () => {
    await db.doc(P.key(1)).delete();
    let d = makeDeps();
    refused(await keysOf(U.A, L, d), 'failed-precondition', 'KEY_UNAVAILABLE');
    ok(d.logs.some((l) => l['event'] === 'unwrap' && l['gen'] === 1 && l['reason'] === 'missing'));

    await db.doc(P.key(1)).set((await db.doc(P.key(0, L2)).get()).data()!);
    d = makeDeps();
    refused(await keysOf(U.A, L, d), 'failed-precondition', 'KEY_UNAVAILABLE');
    ok(d.logs.some((l) => l['gen'] === 1 && l['reason'] === 'auth'));

    await clearAll();
    await seed({ a2: true });
    await db.doc(P.lib()).update({ keyGen: 2 });
    await db.doc(P.key(2)).set((await db.doc(P.key(0)).get()).data()!);
    d = makeDeps();
    refused(await keysOf(U.A, L, d), 'failed-precondition', 'KEY_UNAVAILABLE');
    ok(d.logs.some((l) => l['gen'] === 2 && l['reason'] === 'auth'));
  });

  it('K5 a wrap with the placeholder values (kekVersion 0) never opens', async () => {
    await db.doc(P.key(1)).set({ w: Buffer.alloc(65), kekVersion: 0, at: Timestamp.now() });
    refused(await keysOf(U.A), 'failed-precondition', 'KEY_UNAVAILABLE');
  });

  it('K5 a key document above keyGen is ignored', async () => {
    await db.doc(P.key(5)).set((await db.doc(P.key(0)).get()).data()!);
    eq(gens(await keysOf(U.A)), [0, 1]);
  });

  it('K6 log lines of K1-K5 hold no key, no wrap, no full uid or library id', async () => {
    const d = makeDeps();
    await keysOf(U.A, L, d);
    await keysOf(U.N, L, d);
    await keysOf(null, L, d);
    await call('keys', { lib: 'x' }, { as: U.A, deps: d });
    await db.doc(P.key(1)).set((await db.doc(P.key(0, L2)).get()).data()!);
    await keysOf(U.A, L, d);
    const bad = makeDeps({}, { kek: undefined });
    await keysOf(U.A, L, bad);
    const text = JSON.stringify([...d.logs, ...bad.logs]);
    ok(d.logs.length >= 5);
    for (const g of [0, 1]) {
      for (const secret of [libKey(g), wrapFor(L, g)]) {
        ok(!text.includes(secret.toString('hex')) && !text.includes(secret.toString('base64')) && !text.includes(secret.toString('base64url')));
      }
    }
    for (const full of [L, L2, U.A, U.N, KEK_PAYLOAD.slice(5)]) ok(!text.includes(full), full);
    ok(text.includes(`"l":"${L.slice(0, 4)}"`));
  });

  it('K7 a non-member with a broken KEK gets NOT_MEMBER, a member gets KEY_UNAVAILABLE', async () => {
    const d = makeDeps({}, { kek: undefined });
    refused(await keysOf(U.N, L, d), 'permission-denied', 'NOT_MEMBER');
    refused(await keysOf(U.A, L, d), 'failed-precondition', 'KEY_UNAVAILABLE');
  });

  it('K8 a call does not write anything', async () => {
    const before = await tree();
    const heads = await data(P.lib());
    await keysOf(U.A);
    eq(await tree(), before);
    eq(await data(P.lib()), heads);
  });
});

describe('Create and join make keys', () => {
  const create = (as: string, lib = NEW_LIB, deps?: Deps): Promise<Res> => call('create', { lib }, { as, ...(deps ? { deps } : {}) });

  it('C1 create: keys/0 is a 65 byte wrap by KEK version 1; op keys returns one key; two libraries have different keys', async () => {
    await setCreator(U.C);
    await create(U.C);
    await create(U.C, NEW_LIB2);
    const k0 = (await data(P.key(0, NEW_LIB)))!;
    const w = k0['w'] as Buffer;
    strictEqual(w.length, 65);
    strictEqual(w[0], 1);
    strictEqual(w.readUInt32BE(1), 1);
    strictEqual(k0['kekVersion'], 1);
    const a = await keysOf(U.C, NEW_LIB);
    const b = await keysOf(U.C, NEW_LIB2);
    eq(gens(a), [0]);
    strictEqual(served(a)[0]!.k.length, 44);
    ok(served(a)[0]!.k !== served(b)[0]!.k);
    strictEqual(served(a)[0]!.k, (await openStored(NEW_LIB, 0)).toString('base64'));
  });

  it('C1 the key comes from Deps.random', async () => {
    await setCreator(U.C);
    const asked: number[] = [];
    const d = makeDeps({ random: (n) => (asked.push(n), Buffer.alloc(n, 7)) });
    await create(U.C, NEW_LIB, d);
    eq(asked, [32, 12]);
    eq(await keysOf(U.C, NEW_LIB).then((r) => served(r)[0]!.k), Buffer.alloc(32, 7).toString('base64'));
  });

  it('C2 create again: no second keys/0, same key', async () => {
    await setCreator(U.C);
    await create(U.C);
    const first = served(await keysOf(U.C, NEW_LIB));
    const stored = await data(P.key(0, NEW_LIB));
    const r = await create(U.C);
    eq(r.body, { lib: NEW_LIB, role: 'admin', keyGen: 0, created: false });
    eq(await data(P.key(0, NEW_LIB)), stored);
    eq(served(await keysOf(U.C, NEW_LIB)), first);
    eq(await keyDocs(NEW_LIB), ['0']);
  });

  it('C3 create with the KEK missing or wrong: KEY_UNAVAILABLE and nothing written, the code stays', async () => {
    await setCreatorCode(CODE);
    for (const kek of [undefined, 'kek1:1:' + '55'.repeat(32)]) {
      const d = makeDeps({}, { kek });
      const r = await call('create', { lib: NEW_LIB, code: CODE }, { as: U.C, deps: d });
      refused(r, 'failed-precondition', 'KEY_UNAVAILABLE');
      eq(await tree(NEW_LIB), []);
      ok(!(await has(`creators/${U.C}`)));
      ok(await has(`creatorCodes/${(await import('../../../functions/src/codes.ts')).codeHash(CODE)}`));
    }
  });

  it('J1 join makes no key; a new member gets every generation', async () => {
    const r = await call('join', { lib: L, invite: INVITE, secret: SECRET }, { as: U.N });
    strictEqual(r.status, 200);
    eq(await keyDocs(), ['0', '1']);
    eq(await keysOf(U.N).then((x) => x.body), { lib: L, keyGen: 1, keys: [{ gen: 0, k: b64(0) }, { gen: 1, k: b64(1) }] });
  });
});

describe('Rotation (E14)', () => {
  it('RT1 A removes E: keys/2 is new; A gets three keys; E is NOT_MEMBER', async () => {
    const before = served(await keysOf(U.A));
    strictEqual((await remove(U.A, U.E)).status, 200);
    const now = await keysOf(U.A);
    eq(gens(now), [0, 1, 2]);
    eq(served(now).slice(0, 2), before);
    const k2 = served(now)[2]!.k;
    ok(![b64(0), b64(1)].includes(k2));
    strictEqual(k2, (await openStored(L, 2)).toString('base64'));
    const w = (await data(P.key(2)))!['w'] as Buffer;
    strictEqual(w.length, 65);
    refused(await keysOf(U.E), 'permission-denied', 'NOT_MEMBER');
    eq(await keysOf(U.V).then(gens), [0, 1, 2]);
  });

  it('RT2 remove again, and two removes at once: one new generation in total', async () => {
    await remove(U.A, U.E);
    eq((await remove(U.A, U.E)).body, { member: U.E, removed: false, keyGen: 2 });
    eq(await keyDocs(), ['0', '1', '2']);
    const [x, y] = await Promise.all([remove(U.A, U.V), remove(U.A2, U.V)]);
    eq([x.status, y.status], [200, 200]);
    eq(await keyDocs(), ['0', '1', '2', '3']);
    strictEqual((await headOf()).keyGen, 3);
  });

  it('RT3 E leaves with "delete my data": same as a removal', async () => {
    const r = await call('meDelete', { lib: L }, { as: U.E });
    eq(r.body, { libs: [{ lib: L, result: 'left', keyGen: 2, account: 'deleted' }] });
    eq(await keyDocs(), ['0', '1', '2']);
    eq(await keysOf(U.A).then(gens), [0, 1, 2]);
    refused(await keysOf(U.E), 'permission-denied', 'NOT_MEMBER');
  });

  it('RT4 delete my data over three libraries: one new generation in each library left, none in the one deleted', async () => {
    await makeLib(pad26('xa'), { [U.A]: 'admin', [U.E]: 'editor' });
    await makeLib(pad26('xb'), { [U.E]: 'admin' });
    const r = await call('meDelete', { all: true }, { as: U.E });
    eq(r.status, 200);
    eq(await keyDocs(), ['0', '1', '2']);
    eq(await keyDocs(pad26('xa')), ['0', '1']);
    eq(await keyDocs(pad26('xb')), []);
    eq(await tree(pad26('xb')), []);
    const x1 = await keysOf(U.A, pad26('xa'));
    strictEqual(x1.status, 200, JSON.stringify(x1.body));
    eq(gens(x1), [0, 1]);
  });

  it('RT5 a role change makes no generation', async () => {
    await call('role', { lib: L, member: U.E, role: 'viewer' }, { as: U.A });
    eq(await keyDocs(), ['0', '1']);
    eq(await keysOf(U.E).then(gens), [0, 1]);
  });

  it('RT6 a transaction that runs twice: exactly keys/0..2, and the key served is the one that was committed', async () => {
    const made: Buffer[] = [];
    let runs = 0;
    const d = makeDeps({
      random: (n) => {
        const b = Buffer.from(Array.from({ length: n }, (_, i) => (n === 32 ? 0x90 + made.length : 0x20) + i));
        if (n === 32) made.push(Buffer.from(b));
        return b;
      },
      hook: (name) => {
        if (name === 'remove:written' && ++runs === 1) throw Object.assign(new Error('forced'), { code: 10 });
      },
    });
    strictEqual((await remove(U.A, U.E, d)).status, 200);
    strictEqual(runs, 2);
    strictEqual(made.length, 2, 'a new key for the second run');
    eq(await keyDocs(), ['0', '1', '2']);
    const k2 = served(await keysOf(U.A))[2]!.k;
    strictEqual(k2, Buffer.from(Array.from({ length: 32 }, (_, i) => 0x91 + i)).toString('base64'));
    neq(Buffer.from(k2, 'base64'), made[0]);
  });

  it('RT7 with the KEK missing: remove and leave fail and write nothing; role, a non-member leaving and a sole-member delete work', async () => {
    const d = () => makeDeps({}, { kek: undefined });
    const before = await tree();
    const heads = await data(P.lib());
    refused(await remove(U.A, U.E, d()), 'failed-precondition', 'KEY_UNAVAILABLE');
    refused(await call('meDelete', { lib: L }, { as: U.E, deps: d() }), 'failed-precondition', 'KEY_UNAVAILABLE');
    refused(await call('meDelete', { all: true }, { as: U.E, deps: d() }), 'failed-precondition', 'KEY_UNAVAILABLE');
    eq(await tree(), before);
    eq(await data(P.lib()), heads);

    strictEqual((await call('role', { lib: L, member: U.E, role: 'viewer' }, { as: U.A, deps: d() })).status, 200);
    eq((await call('meDelete', { lib: L }, { as: U.N, deps: d() })).body, { libs: [{ lib: L, result: 'notMember' }] });
    eq((await remove(U.A, U.N, d())).body, { member: U.N, removed: false, keyGen: 1 });
    eq((await call('meDelete', { lib: L2 }, { as: U.N, deps: d() })).body, { libs: [{ lib: L2, result: 'deleted', account: 'deleted' }] });
    eq(await tree(L2), []);
    strictEqual((await call('deleteLibrary', { lib: L }, { as: U.A, deps: d() })).status, 200);
    eq(await tree(), []);
  });

  it('RT7 a wrong KEK (not the one config/server names) is the same as a missing one', async () => {
    const d = makeDeps({}, { kek: 'kek1:1:' + '55'.repeat(32) });
    refused(await remove(U.A, U.E, d), 'failed-precondition', 'KEY_UNAVAILABLE');
    eq(await keyDocs(), ['0', '1']);
  });
});

describe('Races', () => {
  it('CC1 a removal of E racing E\'s own push, 20 rounds: the push is stored or denied, the head stays consistent', async () => {
    const e = await clientDb(U.E);
    let stored = 0;
    for (let round = 0; round < 20; round++) {
      await clearAll();
      await seed({ a2: true });
      const push = (): Promise<boolean> => allowed(pushTo(e, U.E, L, DEV.e, 3, 6, { gen: 1, ct: sealedChunk(L, DEV.e, 3, 1) }));
      // who starts first alternates
      const [wasPushed, r] =
        round % 2 === 0
          ? await Promise.all([push(), remove(U.A, U.E)])
          : await Promise.all([remove(U.A, U.E).then((x) => [x] as const), push()]).then(([[x], p]) => [p, x] as const);
      strictEqual(r.status, 200);
      const h = await headOf();
      strictEqual(h.keyGen, 2);
      strictEqual(h.v, wasPushed ? 7 : 6, `round ${round}`);
      const chunks = (await db.collection(`libraries/${L}/devices/${DEV.e}/chunks`).get()).docs;
      strictEqual(h.devices[DEV.e], chunks.length);
      strictEqual(wasPushed, chunks.length === 3);
      if (wasPushed) {
        stored++;
        const keys = new Map((await keysOf(U.A).then(served)).map((k) => [k.gen, Buffer.from(k.k, 'base64')]));
        const c = chunks.find((x) => x.id.endsWith('3'))!;
        strictEqual(c.get('gen'), 1);
        open(c.get('ct') as Buffer, keys, { kind: 'chunk', lib: L, dev: DEV.e, seq: 3 });
      }
      eq(await keyDocs(), ['0', '1', '2']);
    }
    console.log(`CC1: ${stored} of 20 pushes landed before the removal`);
  });

  it('CC2 a removal of E racing A\'s push sealed with generation 1: stored with gen 1 or retried, and it opens with a served key', async () => {
    const a = await clientDb(U.A);
    for (let round = 0; round < 6; round++) {
      await clearAll();
      await seed({ a2: true });
      const push = (async () => {
        for (;;) {
          const h = await headOf();
          if (await allowed(pushTo(a, U.A, L, DEV.a, 1, h.v + 1, { gen: 1, ct: sealedChunk(L, DEV.a, 1, 1) }))) return;
        }
      })();
      const [, r] = await Promise.all([push, remove(U.A, U.E)]);
      strictEqual(r.status, 200);
      const h = await headOf();
      strictEqual(h.keyGen, 2);
      const keys = new Map((await keysOf(U.A).then(served)).map((k) => [k.gen, Buffer.from(k.k, 'base64')]));
      eq([...keys.keys()], [0, 1, 2]);
      const chunks = (await db.collection(`libraries/${L}/devices/${DEV.a}/chunks`).get()).docs;
      strictEqual(chunks.length, 1);
      strictEqual(chunks[0]!.get('gen'), 1);
      strictEqual(open(chunks[0]!.get('ct') as Buffer, keys, { kind: 'chunk', lib: L, dev: DEV.a, seq: 1 }).toString(), 'chunk 1');
      strictEqual(h.devices[DEV.a], 1);
    }
  });

  it('CC3 op keys by A and E in a loop while E is removed: A never sees a gap, E never sees generation 2', async () => {
    for (let round = 0; round < 5; round++) {
      await clearAll();
      await seed({ a2: true });
      let removed = false;
      const loop = async (who: string): Promise<Res[]> => {
        const out: Res[] = [];
        do out.push(await keysOf(who));
        while (!removed);
        out.push(await keysOf(who)); // one more, after the removal is done
        return out;
      };
      const [forA, forE] = await Promise.all([
        loop(U.A),
        loop(U.E),
        remove(U.A, U.E).then(() => void (removed = true)),
      ]);
      for (const r of forA) {
        strictEqual(r.status, 200);
        const g = gens(r);
        ok(g.length === 2 || g.length === 3, JSON.stringify(g));
        eq(g, g.map((_, i) => i));
        strictEqual((r.body as { keyGen: number }).keyGen, g.length - 1);
        strictEqual(served(r)[0]!.k, b64(0));
      }
      eq(gens(forA.at(-1)!), [0, 1, 2]);
      for (const r of forE) {
        if (r.status === 200) eq(gens(r), [0, 1]);
        else refused(r, 'permission-denied', 'NOT_MEMBER');
      }
      strictEqual(forE.at(-1)!.status, 403);
    }
  });

  it('CC4 ten op keys at once: identical results', async () => {
    const rs = await Promise.all(Array.from({ length: 10 }, (_, i) => keysOf([U.A, U.E, U.V][i % 3]!)));
    for (const r of rs) eq(r.body, rs[0]!.body);
  });
});

describe('Delete and restore (E13)', () => {
  it('DL1 delete library: keys/* gone, op keys is NOT_MEMBER', async () => {
    strictEqual((await call('deleteLibrary', { lib: L }, { as: U.A })).status, 200);
    eq(await keyDocs(), []);
    refused(await keysOf(U.A), 'permission-denied', 'NOT_MEMBER');
    refused(await keysOf(U.E), 'permission-denied', 'NOT_MEMBER');
  });

  it('E13a wraps made in project demo-rl open in project demo-rl2 (the vault has no project input)', async () => {
    await setCreator(U.C);
    await call('create', { lib: NEW_LIB }, { as: U.C });
    await call('remove', { lib: L, member: U.E }, { as: U.A });
    const app = initializeApp({ projectId: 'demo-rl2' }, 'rl2');
    try {
      const db2 = getFirestore(app);
      const copy = async (path: string): Promise<void> => {
        const snap = await db.doc(path).get();
        if (snap.exists) await db2.doc(path).set(snap.data()!);
      };
      for (const lib of [L, NEW_LIB]) {
        for (const path of await tree(lib)) await copy(path);
      }
      const d2 = makeDeps({ db: db2 });
      eq(await keysOf(U.A, L, d2).then((r) => r.body), await keysOf(U.A).then((r) => r.body));
      eq(await keysOf(U.C, NEW_LIB, d2).then((r) => r.body), await keysOf(U.C, NEW_LIB).then((r) => r.body));
      strictEqual((await keysOf(U.A, L, d2).then(gens)).length, 3);
    } finally {
      await deleteApp(app);
      await fetch(`http://${process.env['FIRESTORE_EMULATOR_HOST']}/emulator/v1/projects/demo-rl2/databases/(default)/documents`, { method: 'DELETE' });
    }
  });
});
