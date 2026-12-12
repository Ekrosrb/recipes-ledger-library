// The uid formula against the vectors, and the uid key guard. No emulator.
import { deepStrictEqual, ok, strictEqual, throws } from 'node:assert/strict';
import { describe, it } from 'node:test';
import { KekVault } from '../../../functions/src/keys/vault.ts';
import { ConfiguredUidKey, uidFor } from '../../../functions/src/session/uid.ts';
import { json } from '../vectors/files.ts';
import { FakeConfig, KEK_FP, KEK_PAYLOAD, UID_FP, UID_PAYLOAD } from './fixtures.ts';

const V = json('session/v1/uid.json') as { cases: Array<{ sub: string; uid: string }> };
const S = json('keys/v1/secrets.json') as { uidKey: string };
const key = Buffer.from(S.uidKey, 'hex');

describe('uid vectors', () => {
  it('five subjects', () => {
    strictEqual(V.cases.length, 5);
    for (const c of V.cases) strictEqual(uidFor(key, c.sub), c.uid, c.sub.slice(0, 12));
  });
  it('26 characters of a-z2-7, so 31 with the acct: prefix', () => {
    for (const c of V.cases) {
      ok(/^[a-z2-7]{26}$/.test(c.uid));
      ok(`acct:${c.uid}`.length <= 80);
    }
  });
  it('another key or another subject gives another uid', () => {
    const c = V.cases[0]!;
    ok(uidFor(Buffer.alloc(32, 7), c.sub) !== c.uid);
    ok(uidFor(key, `${c.sub}x`) !== c.uid);
  });
});

function guard(o: { text?: string | undefined; fp?: unknown; test?: boolean; config?: FakeConfig } = {}) {
  const logs: Array<Record<string, unknown>> = [];
  const config = o.config ?? new FakeConfig('fp' in o ? { uidKeyFp: o.fp } : { uidKeyFp: UID_FP });
  const k = new ConfiguredUidKey({
    config, payload: () => ('text' in o ? o.text : UID_PAYLOAD), allowTestKeys: o.test ?? true, log: (l) => logs.push(l),
  });
  return { k, logs, config };
}
const refused = async (p: Promise<unknown>, code: string): Promise<void> => {
  await p.then(() => ok(false, 'should refuse'), (e: { code?: string }) => strictEqual(e.code, code));
};

describe('uid key guard', () => {
  it('matches config/server: ok, and it derives uids', async () => {
    const { k } = guard();
    await k.ready();
    strictEqual(await k.status(), 'ok');
    strictEqual(k.uidOf(V.cases[0]!.sub), V.cases[0]!.uid);
  });
  it('no fingerprint stored: unchecked, allowed', async () => {
    const { k } = guard({ config: new FakeConfig({}) });
    await k.ready();
    strictEqual(await k.status(), 'unchecked');
    strictEqual(k.uidOf('x').length, 26);
  });
  it('another fingerprint: mismatch, NOT_CONFIGURED, no uid', async () => {
    const { k, logs } = guard({ fp: '0000000000000000' });
    await refused(k.ready(), 'NOT_CONFIGURED');
    strictEqual(await k.status(), 'mismatch');
    throws(() => k.uidOf('x'), { code: 'NOT_CONFIGURED' });
    deepStrictEqual(logs, [{ event: 'uidKey', reason: 'mismatch' }]);
  });
  it('a stored fingerprint of another kind of value does not match', async () => {
    for (const fp of [null, 5, '', {}]) await refused(guard({ fp }).k.ready(), 'NOT_CONFIGURED');
  });
  it('missing, empty, malformed', async () => {
    for (const [text, status] of [[undefined, 'missing'], ['', 'missing'], ['  ', 'missing'], ['uid1:zz', 'malformed'], ['kek1:1:' + '00'.repeat(32), 'malformed'], ['uid1:' + '00'.repeat(31), 'malformed']] as const) {
      const g = guard({ text });
      await refused(g.k.ready(), 'NOT_CONFIGURED');
      strictEqual(await g.k.status(), status, String(text));
      ok(!JSON.stringify(g.logs).includes('00'.repeat(8)));
    }
  });
  it('a reading error of the secret is a missing secret', async () => {
    const k = new ConfiguredUidKey({ config: new FakeConfig(), payload: () => { throw new Error('boom'); }, allowTestKeys: true, log: () => {} });
    strictEqual(await k.status(), 'missing');
  });
  it('the published test key is refused outside the emulator', async () => {
    const g = guard({ test: false });
    await refused(g.k.ready(), 'NOT_CONFIGURED');
    strictEqual(await g.k.status(), 'malformed');
    deepStrictEqual(g.logs, [{ event: 'uidKey', reason: 'testKey' }]);
    strictEqual(g.config.reads, 0);
    // a key that is not the test key is fine there
    const real = guard({ test: false, text: `uid1:${'5a'.repeat(32)}`, config: new FakeConfig({}) });
    await real.k.ready();
    strictEqual(await real.k.status(), 'unchecked');
  });
  it('Firestore down: UNAVAILABLE, not remembered', async () => {
    const config = new FakeConfig();
    config.fail = Object.assign(new Error('x'), { code: 14 });
    const { k } = guard({ config });
    await refused(k.ready(), 'UNAVAILABLE');
    strictEqual(await k.status(), 'unchecked');
    config.fail = undefined;
    await k.ready();
    strictEqual(await k.status(), 'ok');
  });
  it('one read of config/server per instance, shared with the KEK guard', async () => {
    const config = new FakeConfig();
    const logs: Array<Record<string, unknown>> = [];
    const vault = new KekVault({
      db: {} as never, config, now: () => new Date(), random: () => new Uint8Array(32), payload: () => KEK_PAYLOAD, allowTestKeys: true, log: (l) => logs.push(l),
    });
    const k = new ConfiguredUidKey({ config, payload: () => UID_PAYLOAD, allowTestKeys: true, log: (l) => logs.push(l) });
    await Promise.all([vault.ready(), k.ready(), vault.status(), k.status()]);
    await vault.ready();
    await k.ready();
    strictEqual(config.reads, 1);
    strictEqual((await vault.status()).kek, 'ok');
    strictEqual(await k.status(), 'ok');
    ok(KEK_FP.length > 0);
  });
  it('a wrong KEK fingerprint does not spoil the uid key, and the other way round', async () => {
    const config = new FakeConfig({ uidKeyFp: UID_FP, kekFp: '1:0000000000000000' });
    const vault = new KekVault({
      db: {} as never, config, now: () => new Date(), random: () => new Uint8Array(32), payload: () => KEK_PAYLOAD, allowTestKeys: true, log: () => {},
    });
    const k = new ConfiguredUidKey({ config, payload: () => UID_PAYLOAD, allowTestKeys: true, log: () => {} });
    strictEqual((await vault.status()).kek, 'mismatch');
    strictEqual(await k.status(), 'ok');
    strictEqual(config.reads, 1);
  });
});
