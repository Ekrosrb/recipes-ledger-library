// Op session on the Auth and Firestore emulators: the real signer (Admin SDK), the real config/server, the unsigned test token.
// The same op through the Functions emulator is in http/session.test.ts.
import { deepStrictEqual as eq, ok, strictEqual } from 'node:assert/strict';
import { describe, it } from 'node:test';
import { json } from '../vectors/files.ts';
import { KekVault } from '../../../functions/src/keys/vault.ts';
import { DEFAULT_ANDROID_CLIENT_IDS } from '../../../functions/src/session/clients.ts';
import { DEV_CLIENT, googleToken, RELEASE_CLIENT } from './google.ts';
import { call, db, errorOf, KEK_PAYLOAD, makeDeps, reseed, TEST_FP } from './support.ts';

reseed();

const uids = json('session/v1/uid.json') as { cases: Array<{ sub: string; uid: string }> };
const uidOf = (sub: string): string => uids.cases.find((c) => c.sub === sub)!.uid;
const DEV_SUB = 'dev-0123456789abcdef';

const session = (g = googleToken(), deps = makeDeps(), extra: object = {}) =>
  call('session', { idToken: g.idToken, salt: g.salt, ...extra }, { as: null, deps });
const jwtPart = (t: string, i: number): Record<string, unknown> => JSON.parse(Buffer.from(t.split('.')[i]!, 'base64url').toString('utf8'));

describe('session on the emulators', () => {
  it('S1 a fake Google token gives a custom token for the uid of the vector', async () => {
    const d = makeDeps();
    const r = await session(googleToken(), d);
    strictEqual(r.status, 200, JSON.stringify(r.body));
    const { token, uid } = r.body as { token: string; uid: string };
    strictEqual(uid, uidOf(DEV_SUB));
    eq(Object.keys(r.body as object).sort(), ['token', 'uid']);
    // U7: the Admin SDK next to the Auth emulator makes an unsigned token that names the uid, and no other claim of ours
    strictEqual(jwtPart(token, 0)['alg'], 'none');
    strictEqual(jwtPart(token, 1)['uid'], uid);
    strictEqual(jwtPart(token, 1)['claims'], undefined);
    eq(d.logs, [{ op: 'session', u: uid.slice(0, 4), ms: d.logs[0]!['ms'] }]);
  });

  it('S2 both Android clients are accepted; another is WRONG_CLIENT', async () => {
    for (const azp of [RELEASE_CLIENT, DEV_CLIENT]) strictEqual((await session(googleToken({ claims: { azp } }))).status, 200);
    const r = await session(googleToken({ claims: { azp: '1-abc.apps.googleusercontent.com' } }));
    strictEqual(r.rpc, 'failed-precondition');
    strictEqual(errorOf(r).code, 'WRONG_CLIENT');
  });

  it('S3 the nonce is bound to this project; the request cannot name another', async () => {
    for (const extra of [{}, { projectId: 'demo-other' }, { project: 'demo-other' }]) {
      const r = await session(googleToken({ project: 'demo-other' }), makeDeps(), extra);
      strictEqual(r.rpc, 'unauthenticated');
      strictEqual(errorOf(r).code, 'TOKEN_INVALID');
    }
    const d = makeDeps();
    await session(googleToken({ project: 'demo-other' }), d);
    strictEqual(d.logs.at(-1)!['r'], 'nonce');
  });

  it('S4 stale and bad tokens: the codes and the HttpsError codes', async () => {
    const old = Math.floor(Date.now() / 1000) - 400;
    const stale = await session(googleToken({ claims: { iat: old, exp: old + 3600 } }));
    strictEqual(stale.rpc, 'unauthenticated');
    strictEqual(errorOf(stale).code, 'TOKEN_STALE');
    const bad = await call('session', { idToken: 'x', salt: 'y' }, { as: null });
    strictEqual(bad.rpc, 'invalid-argument');
    strictEqual(errorOf(bad).code, 'BAD_REQUEST');
  });

  it('S5 a wrong uid key in config/server: NOT_CONFIGURED; none stored: fine', async () => {
    await db.doc('config/server').update({ uidKeyFp: '0000000000000000' });
    const r = await session();
    strictEqual(r.rpc, 'failed-precondition');
    strictEqual(errorOf(r).code, 'NOT_CONFIGURED');
    await db.doc('config/server').set({ api: 1, kekFp: TEST_FP.kekFp });
    strictEqual((await session()).status, 200);
  });

  it('S6 the uid key missing or malformed: NOT_CONFIGURED', async () => {
    for (const uidKey of [undefined, 'uid1:nope']) {
      const r = await session(googleToken(), makeDeps({}, { kek: KEK_PAYLOAD, uidKey }));
      strictEqual(errorOf(r).code, 'NOT_CONFIGURED');
    }
  });

  it('S7 the KEK guard and the uid key guard read config/server once together', async () => {
    const d = makeDeps();
    d.vault = new KekVault({
      db: d.db, config: d.config, now: () => d.now(), random: (n) => d.random(n), payload: () => KEK_PAYLOAD, allowTestKeys: true, log: () => {},
    });
    let reads = 0;
    const doc = d.db.doc.bind(d.db);
    d.db.doc = ((p: string) => (p === 'config/server' && reads++, doc(p))) as typeof d.db.doc;
    try {
      await d.vault.ready();
      strictEqual((await session(googleToken(), d)).status, 200);
      await d.vault.ready();
      strictEqual((await session(googleToken({ salt: 'BBBBBBBBBBBBBBBBBBBBBB' }), d)).status, 200);
    } finally {
      d.db.doc = doc;
    }
    strictEqual(reads, 1);
  });

  it('S8 nothing of the token, sub, salt, nonce, email or name in the log', async () => {
    const d = makeDeps();
    const g = googleToken();
    await session(g, d);
    await session(googleToken({ project: 'demo-other' }), d);
    const text = JSON.stringify(d.logs);
    const payload = jwtPart(g.idToken, 1);
    for (const s of [g.idToken, g.idToken.split('.')[1]!, g.salt, String(payload['nonce']), DEV_SUB, 'example.invalid', 'Sample Person']) {
      ok(!text.includes(s), s);
    }
    strictEqual(DEFAULT_ANDROID_CLIENT_IDS.includes(DEV_CLIENT), true);
  });

  it('S9 the other ops still refuse a caller who has no sign-in', async () => {
    for (const op of ['create', 'join', 'role', 'remove', 'meDelete', 'deleteLibrary', 'keys', 'mine']) {
      const r = await call(op, {}, { as: null });
      strictEqual(r.rpc, 'unauthenticated', op);
    }
  });
});
