// A1-A5: auth, op table, request data checks, error details and log lines (D36 §2.4).
import { deepStrictEqual, strictEqual, ok as assert } from 'node:assert/strict';
import { describe, it } from 'node:test';
import { RPC } from '../../../functions/src/errors.ts';
import { MAX_DATA_BYTES, OPS } from '../../../functions/src/ops.ts';
import { call, errorOf, L, makeDeps, reseed, setCreator, U, db } from './support.ts';

reseed();

describe('A1 no valid caller', () => {
  const cases: Array<[string, string | null, string]> = [
    ['not signed in', null, 'custom'],
    ['anonymous', U.A, 'anonymous'],
    ['password', U.A, 'password'],
    ['google.com', U.A, 'google.com'],
    ['empty uid', '', 'custom'],
  ];
  for (const [name, as, provider] of cases) {
    it(name, async () => {
      const r = await call('deleteLibrary', { lib: L }, { as, provider });
      strictEqual(r.rpc, 'unauthenticated');
      deepStrictEqual(r.body, { error: { code: 'UNAUTHENTICATED' } });
      strictEqual((await db.doc(`libraries/${L}`).get()).get('deleting'), undefined);
    });
  }
  it('a uid that cannot be a document id', async () => {
    for (const as of ['a/b', 'x'.repeat(129)]) strictEqual((await call('deleteLibrary', { lib: L }, { as })).rpc, 'unauthenticated');
  });
  it('no Firestore read before the caller is checked', async () => {
    const d = makeDeps();
    let touched = 0;
    const doc = d.db.doc.bind(d.db);
    d.db.doc = ((p: string) => (touched++, doc(p))) as typeof d.db.doc;
    try {
      await call('deleteLibrary', { lib: L }, { deps: d });
      await call('deleteLibrary', { lib: L }, { deps: d, as: U.A, provider: 'anonymous' });
    } finally {
      d.db.doc = doc;
    }
    strictEqual(touched, 0);
  });
});

describe('A3 unknown ops', () => {
  it('no op, unknown op, wrong type, inherited names', async () => {
    for (const raw of [{}, { op: 'nothing' }, { op: 1 }, { op: null }, { op: 'toString' }, { op: '__proto__' }, { op: 'Create' }, { op: '/v1/libraries' }]) {
      const r = await call('', undefined, { as: U.A, raw });
      strictEqual(r.rpc, 'unimplemented', JSON.stringify(raw));
      strictEqual(errorOf(r).code, 'API_UNSUPPORTED');
    }
  });
  it('the table: the ops of the membership code plus keys and mine need a sign-in; session and health do not', () => {
    deepStrictEqual(Object.keys(OPS).sort(), ['create', 'deleteLibrary', 'health', 'join', 'keys', 'meDelete', 'mine', 'remove', 'role', 'session']);
    for (const [name, op] of Object.entries(OPS)) strictEqual(op.auth, name === 'session' || name === 'health' ? 'none' : 'user', name);
  });
});

describe('A4 bad requests', () => {
  const bad = async (raw: unknown) => {
    const r = await call('', undefined, { as: U.A, raw });
    strictEqual(r.rpc, 'invalid-argument', JSON.stringify(raw)?.slice(0, 80));
    strictEqual(errorOf(r).code, 'BAD_REQUEST');
  };
  it('data that is not an object', async () => {
    for (const raw of [undefined, null, 'role', 5, true, [1], [{ op: 'role' }]]) await bad(raw);
  });
  it('data over 4 KiB of JSON, the op included', async () => {
    const base = { op: 'role', lib: L, member: U.E, role: 'viewer', pad: '' };
    const pad = 'x'.repeat(MAX_DATA_BYTES - Buffer.byteLength(JSON.stringify(base)));
    const exact = { ...base, pad };
    strictEqual(Buffer.byteLength(JSON.stringify(exact)), MAX_DATA_BYTES);
    strictEqual((await call('', undefined, { as: U.A, raw: exact })).status, 200);
    await bad({ ...exact, pad: pad + 'x' });
    await bad({ op: 'role', lib: L, member: U.E, role: 'viewer', pad: 'é'.repeat(2100) });
  });
  it('bad ids and role', async () => {
    const role = (data: object) => call('role', data, { as: U.A });
    for (const data of [
      { lib: 'short', member: U.E, role: 'viewer' },
      { lib: L.toUpperCase(), member: U.E, role: 'viewer' },
      { lib: L, member: 'a/b', role: 'viewer' },
      { lib: L, member: '', role: 'viewer' },
      { lib: L, member: 'x'.repeat(129), role: 'viewer' },
      { lib: L, member: U.E, role: 'owner' },
      { lib: L, member: U.E },
    ]) {
      const r = await role(data);
      strictEqual(r.rpc, 'invalid-argument', JSON.stringify(data));
    }
  });
  it('unknown fields are ignored', async () => {
    const r = await call('role', { lib: L, member: U.E, role: 'editor', extra: 1 }, { as: U.A });
    strictEqual(r.status, 200);
  });
});

describe('A5 error details and log', () => {
  it('details have the code only, or the code and libs', async () => {
    const r = await call('role', { lib: L, member: U.E, role: 'viewer' }, { as: U.E });
    strictEqual(r.rpc, 'permission-denied');
    deepStrictEqual(r.body, { error: { code: 'NOT_ALLOWED' } });
  });

  it('every code answers with the HttpsError code of the table', async () => {
    const one = async (code: keyof typeof RPC, r: Awaited<ReturnType<typeof call>>) => {
      strictEqual(errorOf(r).code, code);
      strictEqual(r.rpc, RPC[code]);
    };
    await one('NOT_ALLOWED', await call('role', { lib: L, member: U.E, role: 'viewer' }, { as: U.E }));
    await one('NOT_MEMBER', await call('role', { lib: L, member: U.E, role: 'viewer' }, { as: U.N }));
    await one('MEMBER_GONE', await call('role', { lib: L, member: U.N, role: 'viewer' }, { as: U.A }));
    await setCreator(U.C);
    await one('LIBRARY_EXISTS', await call('create', { lib: L }, { as: U.C }));
    await one('INVITE_INVALID', await call('join', { lib: L, invite: L, secret: L }, { as: U.N }));
    await one('CREATOR_CODE_INVALID', await call('create', { lib: 'b'.repeat(26), code: 'c'.repeat(26) }, { as: U.N }));
    await one('LAST_ADMIN', await call('role', { lib: L, member: U.A, role: 'viewer' }, { as: U.A }));
    await one('BAD_REQUEST', await call('role', { lib: 'x' }, { as: U.A }));
    await one('UNAUTHENTICATED', await call('role', { lib: L }));
    await one('API_UNSUPPORTED', await call('nope', {}, { as: U.A }));
  });

  it('log line has the op and short ids only, no full id', async () => {
    const d = makeDeps();
    await call('role', { lib: L, member: U.E, role: 'viewer' }, { as: U.A, deps: d });
    await call('nothing', {}, { as: U.A, deps: d });
    await call('join', { lib: L, invite: L, secret: L }, { as: U.C, deps: d });
    await call('role', { lib: L }, { deps: d });
    strictEqual(d.logs.length, 4);
    const first = d.logs[0]!;
    deepStrictEqual(Object.keys(first).sort(), ['l', 'ms', 'op', 'u']);
    strictEqual(first['op'], 'role');
    strictEqual(first['u'], 'uid-');
    strictEqual(first['l'], L.slice(0, 4));
    assert(!JSON.stringify(d.logs).includes('uid-creator'));
    assert(!JSON.stringify(d.logs).includes(U.E));
    deepStrictEqual([d.logs[1]!['op'], d.logs[1]!['code']], ['unknown', 'API_UNSUPPORTED']);
    strictEqual(d.logs[2]!['code'], 'INVITE_INVALID');
    deepStrictEqual([d.logs[3]!['op'], d.logs[3]!['code']], ['role', 'UNAUTHENTICATED']);
  });

  it('an unknown op name is never logged', async () => {
    const d = makeDeps();
    await call('', undefined, { as: U.A, deps: d, raw: { op: 'secret-looking-op-name' } });
    assert(!JSON.stringify(d.logs).includes('secret-looking'));
  });
});
