// Op health on the Auth and Firestore emulators: the real signer and the real config/server.
// The same op through the Functions emulator is in http/health.test.ts.
import { deepStrictEqual as eq, ok, strictEqual } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { DEFAULT_ANDROID_CLIENT_IDS, DEFAULT_WEB_CLIENT_ID } from '../../../functions/src/session/clients.ts';
import { call, db, KEK_PAYLOAD, makeDeps, reseed, TEST_FP } from './support.ts';

reseed();

const api = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', '..', 'functions', 'api.json'), 'utf8')) as { min: number; max: number; version: string };
const health = async (deps = makeDeps(), o: { as?: string | null } = {}) => (await call('health', {}, { as: o.as ?? null, deps })).body as any;

describe('health on the emulators', () => {
  it('H1 all checks ok, with no sign-in', async () => {
    const d = makeDeps();
    const r = await call('health', {}, { as: null, deps: d });
    strictEqual(r.status, 200);
    const h = r.body as any;
    eq(h.checks, { firestore: 'ok', uidKey: 'ok', kek: 'ok', signing: 'ok', clients: 'ok' });
    strictEqual(h.service, 'recipes-ledger-library');
    strictEqual(h.version, api.version);
    eq(h.api, { min: api.min, max: api.max });
    eq(h.clients, { web: DEFAULT_WEB_CLIENT_ID, android: DEFAULT_ANDROID_CLIENT_IDS.split(',') });
    ok(!Number.isNaN(Date.parse(h.at)));
    eq(d.logs.map((l) => Object.keys(l).sort()), [['ms', 'op']]);
  });

  it('H2 it names a wrong or missing secret, and says nothing of the secrets themselves', async () => {
    const a = await health(makeDeps({}, { kek: undefined, uidKey: undefined }));
    eq(a.checks, { firestore: 'ok', uidKey: 'missing', kek: 'missing', signing: 'ok', clients: 'ok' });
    await db.doc('config/server').update({ uidKeyFp: '0000000000000000', kekFp: '1:0000000000000000' });
    const b = await health();
    eq(b.checks, { firestore: 'ok', uidKey: 'mismatch', kek: 'mismatch', signing: 'ok', clients: 'ok' });
    const text = JSON.stringify([a, b]);
    for (const s of [TEST_FP.uidKeyFp, TEST_FP.kekFp, KEK_PAYLOAD, '0000000000000000', 'uid1', 'kek1']) ok(!text.includes(s), s);
  });

  it('H3 no fingerprints stored: unchecked', async () => {
    await db.doc('config/server').set({ api: 1 });
    eq((await health()).checks, { firestore: 'ok', uidKey: 'unchecked', kek: 'unchecked', signing: 'ok', clients: 'ok' });
  });

  it('H4 a signed-in caller gets the same answer; the probe made no Auth user', async () => {
    const h = await health(makeDeps(), { as: 'uid-admin' });
    eq(h.checks.signing, 'ok');
    const r = await fetch(`http://${process.env['FIREBASE_AUTH_EMULATOR_HOST']}/identitytoolkit.googleapis.com/v1/projects/demo-rl/accounts:lookup`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer owner' }, body: JSON.stringify({ localId: ['rl-health-probe'] }),
    });
    eq(((await r.json()) as { users?: unknown[] }).users ?? [], []);
  });
});
