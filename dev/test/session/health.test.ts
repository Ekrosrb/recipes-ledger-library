// Op health with fakes. No emulator.
import { deepStrictEqual, ok, strictEqual } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { DEFAULT_ANDROID_CLIENT_IDS, DEFAULT_WEB_CLIENT_ID } from '../../../functions/src/session/clients.ts';
import { callOp, FakeConfig, fakeDeps, KEK_FP, NOW, UID_FP, UID_PAYLOAD } from './fixtures.ts';

const api = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', '..', 'functions', 'api.json'), 'utf8')) as { min: number; max: number; version: string };
const health = async (d: ReturnType<typeof fakeDeps>): Promise<any> => (await callOp(d, { op: 'health' })).body;

describe('health', () => {
  it('everything fine: the answer of the contract', async () => {
    const d = fakeDeps();
    const h = await health(d);
    deepStrictEqual(Object.keys(h).sort(), ['api', 'at', 'checks', 'clients', 'service', 'version']);
    strictEqual(h.service, 'recipes-ledger-library');
    strictEqual(h.version, api.version);
    deepStrictEqual(h.api, { min: api.min, max: api.max });
    deepStrictEqual(h.clients, { web: DEFAULT_WEB_CLIENT_ID, android: DEFAULT_ANDROID_CLIENT_IDS.split(',') });
    deepStrictEqual(h.checks, { firestore: 'ok', uidKey: 'ok', kek: 'ok', signing: 'ok', clients: 'ok' });
    strictEqual(h.at, new Date(NOW).toISOString());
  });
  it('api.json names version 0.5.0', () => {
    strictEqual(api.version, '0.5.0');
  });
  it('needs no sign-in, and writes one line with the op and ms only', async () => {
    const d = fakeDeps();
    strictEqual((await callOp(d, { op: 'health' })).ok, true);
    deepStrictEqual(d.logs, [{ op: 'health', ms: 0 }]);
  });
  it('no secret, fingerprint, uid or token in the answer', async () => {
    const d = fakeDeps();
    const text = JSON.stringify(await health(d));
    for (const s of [UID_FP, KEK_FP, KEK_FP.split(':')[1]!, UID_PAYLOAD, UID_PAYLOAD.slice(5), 'rl-health-probe', 'fake-custom-token', '"uid"', 'kek1', 'uid1']) {
      ok(!text.includes(s), s);
    }
    ok(!/[a-z2-7]{26}/.test(text.replaceAll(/https?:\/\/\S+/g, '')), 'no 26 character id');
  });
  it('the signing probe uses one fixed uid and discards the token', async () => {
    const d = fakeDeps();
    await health(d);
    deepStrictEqual(d.signed, ['rl-health-probe']);
  });
  it('a missing or wrong uid key and a wrong KEK are named; the rest stays ok', async () => {
    const a = await health(fakeDeps({ uidKeyText: undefined }));
    deepStrictEqual(a.checks, { firestore: 'ok', uidKey: 'missing', kek: 'ok', signing: 'ok', clients: 'ok' });
    const b = await health(fakeDeps({ uidKeyText: 'uid1:xx' }));
    strictEqual(b.checks.uidKey, 'malformed');
    const c = await health(fakeDeps({ config: new FakeConfig({ uidKeyFp: '0000000000000000', kekFp: KEK_FP }) }));
    strictEqual(c.checks.uidKey, 'mismatch');
    const e = await health(fakeDeps({ config: new FakeConfig({}) }));
    strictEqual(e.checks.uidKey, 'unchecked');
    const k = fakeDeps();
    (k as { vault: unknown }).vault = { status: async () => ({ kek: 'mismatch', fp: KEK_FP }) };
    const h = await health(k);
    strictEqual(h.checks.kek, 'mismatch');
    ok(!JSON.stringify(h).includes(KEK_FP));
  });
  it('signing refused: fail', async () => {
    const h = await health(fakeDeps({ signer: { customToken: async () => { throw new Error('no permission'); } } }));
    strictEqual(h.checks.signing, 'fail');
  });
  it('Firestore down: fail, and the guards say unchecked', async () => {
    const config = new FakeConfig();
    config.fail = new Error('down');
    const h = await health(fakeDeps({ config }));
    strictEqual(h.checks.firestore, 'fail');
    strictEqual(h.checks.uidKey, 'unchecked');
  });
  it('bad client parameters: bad, and no client ids shown', async () => {
    const h = await health(fakeDeps({ web: 'not-a-client' }));
    strictEqual(h.checks.clients, 'bad');
    deepStrictEqual(h.clients, { web: '', android: [] });
  });
  it('the answer is kept for 10 minutes per instance, then made again', async () => {
    const config = new FakeConfig();
    const d = fakeDeps({ config });
    const first = await health(d);
    d.setNow(NOW + 9 * 60_000 + 59_000);
    deepStrictEqual(await health(d), first);
    strictEqual(d.signed.length, 1);
    strictEqual(config.reads, 1);
    d.setNow(NOW + 10 * 60_000);
    const later = await health(d);
    strictEqual(d.signed.length, 2);
    strictEqual(later.at, new Date(NOW + 10 * 60_000).toISOString());
  });
  it('an answer with a failed check is kept for 30 seconds only, so a late permission shows up', async () => {
    let allowed = false;
    const d = fakeDeps({
      signer: { customToken: async () => { if (!allowed) throw new Error('no permission'); return 'fake-custom-token'; } },
    });
    strictEqual((await health(d)).checks.signing, 'fail');
    allowed = true;
    d.setNow(NOW + 29_000);
    strictEqual((await health(d)).checks.signing, 'fail');
    d.setNow(NOW + 30_000);
    const later = await health(d);
    strictEqual(later.checks.signing, 'ok');
    d.setNow(NOW + 30_000 + 9 * 60_000);
    deepStrictEqual(await health(d), later);
    d.setNow(NOW + 30_000 + 10 * 60_000);
    strictEqual((await health(d)).at, new Date(NOW + 30_000 + 10 * 60_000).toISOString());
  });
  it('any check that is not ok counts: bad clients, unchecked fingerprints', async () => {
    for (const o of [{ web: 'not-a-client' }, { config: new FakeConfig({}) }]) {
      const d = fakeDeps(o);
      await health(d);
      d.setNow(NOW + 30_000);
      await health(d);
      strictEqual(d.signed.length, 2, JSON.stringify(Object.keys(o)));
    }
  });
  it('a probe that throws is not kept', async () => {
    const d = fakeDeps();
    let broken = true;
    (d as { vault: unknown }).vault = { status: async () => { if (broken) throw new Error('down'); return { kek: 'ok' }; } };
    const a = await callOp(d, { op: 'health' });
    strictEqual(a.ok, false);
    broken = false;
    const b = await callOp(d, { op: 'health' });
    strictEqual(b.ok, true);
    strictEqual((await callOp(d, { op: 'health' })).ok, true);
    strictEqual(d.signed.length, 1);
  });
  it('callers who arrive while a failing probe runs share it', async () => {
    let probes = 0;
    const d = fakeDeps({ signer: { customToken: async () => { probes++; throw new Error('no permission'); } } });
    await Promise.all([health(d), health(d), health(d)]);
    strictEqual(probes, 1);
  });
  it('asked at once, one probe', async () => {
    const d = fakeDeps();
    await Promise.all([health(d), health(d), health(d)]);
    strictEqual(d.signed.length, 1);
  });
  it('30 calls a minute shared with session; the 31st is BUSY, even when the answer is kept', async () => {
    const d = fakeDeps();
    for (let i = 0; i < 30; i++) strictEqual((await callOp(d, { op: 'health' })).ok, true);
    const a = await callOp(d, { op: 'health' });
    strictEqual(a.code, 'BUSY');
    strictEqual(a.rpc, 'resource-exhausted');
    strictEqual(d.logs.at(-1)?.['r'], 'rate');
  });
});
