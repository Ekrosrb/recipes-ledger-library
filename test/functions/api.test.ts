// A1-A5: auth, routing, body checks, error body and log lines (spec §7).
import { deepStrictEqual, strictEqual, ok as assert } from 'node:assert/strict';
import { describe, it } from 'node:test';
import { call, clearAll, errorOf, L, makeDeps, reseed, seed, token, U, ok as okCall, db } from './support.ts';

reseed();

function counting() {
  const d = makeDeps();
  let reads = 0;
  const real = d.db.getAll.bind(d.db);
  d.db.getAll = ((...a: Parameters<typeof real>) => (reads++, real(...a))) as typeof d.db.getAll;
  return { d, reads: () => reads };
}

describe('A1 no valid caller', () => {
  const cases: Array<[string, Parameters<typeof call>[2]]> = [
    ['no header', {}],
    ['garbage token', { token: 'not-a-token' }],
    ['other project', { token: token(U.A, { project: 'other-project' }) }],
    ['expired', { token: token(U.A, { expiresIn: -7200 }) }],
  ];
  for (const [name, o] of cases) {
    it(name, async () => {
      const { d } = counting();
      const r = await call('/v1/libraries/delete', { lib: L }, { ...o, deps: d });
      strictEqual(r.status, 401);
      deepStrictEqual(r.body, { error: { code: 'UNAUTHENTICATED' } });
      strictEqual((await db.doc(`libraries/${L}`).get()).get('deleting'), undefined);
    });
  }
  it('no Firestore read before the token is checked', async () => {
    const d = makeDeps();
    let touched = 0;
    const doc = d.db.doc.bind(d.db);
    d.db.doc = ((p: string) => (touched++, doc(p))) as typeof d.db.doc;
    await call('/v1/libraries/delete', { lib: L }, { deps: d });
    await call('/v1/libraries/delete', { lib: L }, { deps: d, token: token(U.A, { project: 'x' }) });
    strictEqual(touched, 0);
  });
});

describe('A2 other sign-in providers', () => {
  for (const provider of ['anonymous', 'password', 'google.com']) {
    it(provider, async () => {
      const r = await call('/v1/libraries/delete', { lib: L }, { token: token(U.A, { provider }) });
      strictEqual(r.status, 401);
      strictEqual(errorOf(r).code, 'UNAUTHENTICATED');
    });
  }
});

describe('A3 unknown routes', () => {
  it('unknown path, wrong method, v2', async () => {
    for (const [method, path] of [['POST', '/v1/nothing'], ['GET', '/v1/libraries'], ['POST', '/v2/libraries'], ['POST', '/']] as const) {
      const r = await call(path, {}, { as: U.A, method });
      strictEqual(r.status, 404, `${method} ${path}`);
      strictEqual(errorOf(r).code, 'API_UNSUPPORTED');
    }
  });
  it('a trailing slash is the same route', async () => {
    const r = await call('/v1/members/role/', { lib: L, member: U.E, role: 'editor' }, { as: U.A });
    strictEqual(r.status, 200);
  });
});

describe('A4 bad requests', () => {
  const bad = async (body: unknown, o: { raw?: string } = {}) => {
    const r = await call('/v1/members/role', body, { as: U.A, ...o });
    strictEqual(r.status, 400, JSON.stringify(body));
    strictEqual(errorOf(r).code, 'BAD_REQUEST');
  };
  it('not JSON, not an object', async () => {
    await bad(undefined, { raw: 'nope' });
    await bad(undefined, { raw: '' });
    await bad([1]);
    await bad(null);
  });
  it('body over 4 KiB', async () => {
    const fit = JSON.stringify({ lib: L, member: U.E, role: 'viewer', pad: '' });
    const pad = 'x'.repeat(4096 - fit.length);
    const exact = JSON.stringify({ lib: L, member: U.E, role: 'viewer', pad });
    strictEqual(Buffer.byteLength(exact), 4096);
    const r = await call('/v1/members/role', undefined, { as: U.A, raw: exact });
    strictEqual(r.status, 200);
    await bad(undefined, { raw: exact + ' ' });
  });
  it('bad ids and role', async () => {
    await bad({ lib: 'short', member: U.E, role: 'viewer' });
    await bad({ lib: L.toUpperCase(), member: U.E, role: 'viewer' });
    await bad({ lib: L, member: 'a/b', role: 'viewer' });
    await bad({ lib: L, member: '', role: 'viewer' });
    await bad({ lib: L, member: 'x'.repeat(129), role: 'viewer' });
    await bad({ lib: L, member: U.E, role: 'owner' });
    await bad({ lib: L, member: U.E });
  });
  it('unknown fields are ignored', async () => {
    const r = await call('/v1/members/role', { lib: L, member: U.E, role: 'editor', extra: 1 }, { as: U.A });
    strictEqual(r.status, 200);
  });
});

describe('A5 error body and log', () => {
  it('error body has the code only', async () => {
    const r = await call('/v1/members/role', { lib: L, member: U.E, role: 'viewer' }, { as: U.E });
    strictEqual(r.status, 403);
    deepStrictEqual(r.body, { error: { code: 'NOT_ALLOWED' } });
  });
  it('log line has short ids only, no token, body or full id', async () => {
    const d = makeDeps();
    const t = token(U.A);
    await call('/v1/members/role', { lib: L, member: U.E, role: 'viewer' }, { token: t, deps: d });
    await call('/v1/nothing', {}, { as: U.A, deps: d });
    await call('/v1/join', { lib: L, invite: L, secret: L }, { as: U.C, deps: d });
    strictEqual(d.logs.length, 3);
    const first = d.logs[0]!;
    deepStrictEqual(Object.keys(first).sort(), ['l', 'ms', 'route', 'status', 'u']);
    strictEqual(first['u'], 'uid-');
    strictEqual(first['l'], L.slice(0, 4));
    assert(!JSON.stringify(d.logs).includes(t));
    assert(!JSON.stringify(d.logs).includes('uid-creator'));
    assert(!JSON.stringify(d.logs).includes(U.E));
    strictEqual(d.logs[1]!['route'], 'unknown');
    strictEqual(d.logs[2]!['code'], 'INVITE_INVALID');
  });
});


