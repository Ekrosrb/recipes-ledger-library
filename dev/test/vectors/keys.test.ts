// U2-U7: the key formats of vectors/keys/v1 (wrap, secrets, backup string) and the helper that scripts call.
import { deepStrictEqual as eq, ok, strictEqual, throws } from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { Firestore } from '../../../functions/testing/admin.ts';
import { aadOf } from '../../../functions/src/crypto/wire-v1.ts';
import {
  decodeBackup, encodeBackup, formatKekRing, formatUidKey, kekFp, newSecrets, parseKekRing, parseUidKey, SecretError, uidKeyFp,
} from '../../../functions/src/keys/secrets.ts';
import { codeHash, newCreatorCode } from '../../../functions/src/codes.ts';
import { run } from '../../../functions/src/keys/tool.ts';
import { DEFAULT_ANDROID_CLIENT_IDS, DEFAULT_WEB_CLIENT_ID } from '../../../functions/src/session/clients.ts';
import { KekVault } from '../../../functions/src/keys/vault.ts';
import { UnwrapError, unwrapKey, wrapKey } from '../../../functions/src/keys/wrap.ts';
import { DIR, generate } from '../../scripts/gen-key-vectors.ts';
import { bytes, json, list, sha256, VECTORS } from './files.ts';

const K = 'keys/v1/';
const hex = (s: string): Buffer => Buffer.from(s, 'hex');
const S = json(K + 'secrets.json');
const ring = parseKekRing(S.kekPayloadRing);
const LIB: string = json('crypto/v1/keys.json').lib;

describe('keys/v1 files', () => {
  it('manifest lists every file with its hash, sorted', () => {
    const m = json(K + 'manifest.json') as Array<{ file: string; sha256: string }>;
    eq(m.map((e) => e.file), list(K).filter((f) => f !== 'manifest.json').sort());
    for (const e of m) strictEqual(sha256(bytes(K + e.file)), e.sha256, e.file);
    strictEqual(bytes(K + 'manifest.json').toString('utf8'), JSON.stringify(m.map((e) => ({ file: e.file, sha256: e.sha256 }))));
  });

  it('the generator writes exactly these files', () => {
    const files = generate();
    eq([...files.keys()].sort(), list(K));
    for (const [f, text] of files) strictEqual(readFileSync(join(DIR, f), 'utf8'), text, f);
  });

  it('every key in the files is a published test key', () => {
    ok(String(S.note).startsWith('TEST ONLY'));
  });
});

describe('U2 wrap', () => {
  it('fixed nonce gives the same bytes; open gives the key; AAD is as written', () => {
    const files = list(K + 'wrap');
    eq(files, ['g0_v1.json', 'g0_v2.json', 'g1_v1.json']);
    for (const f of files) {
      const v = json(`${K}wrap/${f}`);
      const kek = { version: v.kekVersion, key: hex(v.kek) };
      const w = wrapKey(kek, hex(v.key), v.lib, v.gen, hex(v.nonce));
      strictEqual(w.toString('hex'), v.w, f);
      strictEqual(w.length, 65);
      strictEqual(v.aad, `rl1|wrap|${v.kekVersion}|${v.lib}|${v.gen}`);
      strictEqual(aadOf(v.kekVersion, { kind: 'wrap', lib: v.lib, g: v.gen }), v.aad);
      strictEqual(unwrapKey(ring, v.lib, v.gen, { w: hex(v.w), kekVersion: v.kekVersion }).toString('hex'), v.key, f);
    }
  });

  it('the library keys are the ones of crypto/v1', () => {
    const keys = json('crypto/v1/keys.json').keys as Array<{ gen: number; k: string }>;
    for (const f of ['g0_v1', 'g1_v1']) {
      const v = json(`${K}wrap/${f}.json`);
      strictEqual(v.lib, LIB);
      strictEqual(v.key, keys.find((k) => k.gen === v.gen)!.k);
    }
  });
});

describe('U3 invalid wraps', () => {
  it('each one is refused with the listed reason', () => {
    const files = list(K + 'invalid');
    strictEqual(files.length, 8);
    for (const f of files) {
      const v = json(`${K}invalid/${f}`);
      throws(
        () => unwrapKey(ring, v.lib, v.gen, { w: hex(v.w), kekVersion: v.kekVersion }),
        (e) => e instanceof UnwrapError && e.reason === v.reason,
        f,
      );
    }
    eq(new Set(files.map((f) => json(`${K}invalid/${f}`).reason)), new Set(['auth', 'mismatch', 'unknownKek', 'malformed']));
  });

  it('missing w, wrong type, kekVersion 0 (the old placeholder)', () => {
    throws(() => unwrapKey(ring, LIB, 0, { kekVersion: 1 }), (e) => e instanceof UnwrapError && e.reason === 'missing');
    throws(() => unwrapKey(ring, LIB, 0, { w: 'text', kekVersion: 1 }), (e) => e instanceof UnwrapError && e.reason === 'malformed');
    throws(() => unwrapKey(ring, LIB, 0, { w: Buffer.alloc(65), kekVersion: 0 }), (e) => e instanceof UnwrapError && e.reason === 'malformed');
  });
});

describe('U4 secrets and fingerprints', () => {
  it('payload.json', () => {
    const cases = json(K + 'payload.json') as Array<{ kind: 'uid' | 'kek'; text: string; ok?: any; error?: string }>;
    ok(cases.length >= 15);
    for (const c of cases) {
      const parse = (): unknown => (c.kind === 'uid' ? { key: parseUidKey(c.text).toString('hex') } : { ring: parseKekRing(c.text).map((e) => ({ version: e.version, key: e.key.toString('hex') })) });
      if (c.ok) eq(parse(), c.ok, c.text);
      else throws(parse, (e) => e instanceof SecretError && e.reason === c.error, c.text);
    }
  });

  it('text form and fingerprints of the test secrets', () => {
    strictEqual(formatUidKey(hex(S.uidKey)), S.uidPayload);
    strictEqual(uidKeyFp(parseUidKey(S.uidPayload)), S.uidKeyFp);
    strictEqual(S.uidKeyFp.length, 16);
    strictEqual(formatKekRing(parseKekRing(S.kekPayloadRing)), S.kekPayloadRing);
    const v1 = parseKekRing(S.kekPayloadV1)[0]!;
    strictEqual(kekFp(v1), S.kekFp['1']);
    strictEqual(kekFp(ring[0]!), S.kekFp['2']);
    ok(/^1:[0-9a-f]{16}$/.test(S.kekFp['1']));
  });

  it('the two kinds do not give the same fingerprint for the same bytes', () => {
    const key = hex(S.uidKey);
    ok(uidKeyFp(key) !== kekFp({ version: 1, key }).slice(2));
  });

  it('new secrets are valid, 32 random bytes each, and different every time', () => {
    const a = newSecrets();
    const b = newSecrets();
    strictEqual(parseUidKey(a.uid).length, 32);
    strictEqual(parseKekRing(a.kek)[0]!.version, 1);
    ok(a.uid !== b.uid && a.kek !== b.kek);
  });
});

describe('U5 backup string', () => {
  const file = json(K + 'backup.json');

  it('encode gives the string; decode (any case, spaces, dashes) gives the secrets back', () => {
    strictEqual(file.valid.length, 2);
    for (const v of file.valid) {
      const keks = v.keks.map((e: any) => ({ version: e.version, key: hex(e.key) }));
      strictEqual(encodeBackup({ uidKey: hex(v.uidKey), keks }), v.string);
      for (const text of [v.string, v.string.toLowerCase(), v.string.replace(/-/g, ' '), `  ${v.string.replace(/-/g, '')}\n`]) {
        const back = decodeBackup(text);
        strictEqual(back.uidKey.toString('hex'), v.uidKey);
        eq(back.keks.map((e) => ({ version: e.version, key: e.key.toString('hex') })), v.keks);
      }
    }
  });

  it('shape: RLB1 and groups of 5, about 150 characters for one KEK', () => {
    const s: string = file.valid[0].string;
    ok(/^RLB1(-[A-Z2-7]{5})+(-[A-Z2-7]{1,5})?$/.test(s));
    ok(s.length > 140 && s.length < 160, String(s.length));
  });

  it('each bad string is refused with the listed reason', () => {
    ok(file.bad.length >= 10);
    for (const b of file.bad) {
      throws(() => decodeBackup(b.string), (e) => e instanceof SecretError && e.reason === b.error, b.name);
    }
  });

  it('round trip with 1 to 4 KEKs', () => {
    for (let n = 1; n <= 4; n++) {
      const keks = Array.from({ length: n }, (_, i) => ({ version: 10 - i, key: Buffer.alloc(32, i + 1) }));
      const s = { uidKey: Buffer.alloc(32, 9), keks };
      const back = decodeBackup(encodeBackup(s));
      eq(back.keks, keks);
      eq(back.uidKey, s.uidKey);
    }
  });
});

describe('U6 the test KEK outside the emulator', () => {
  const noDb = {} as Firestore;
  const make = (allowTestKeys: boolean, payload: string | undefined) =>
    new KekVault({ db: noDb, now: () => new Date(), random: () => Buffer.alloc(32), payload: () => payload, allowTestKeys, log: () => {} });

  it('refused without the flag: KEY_UNAVAILABLE before any read', async () => {
    for (const p of [S.kekPayloadV1, S.kekPayloadRing]) {
      const v = make(false, p);
      await v.ready().then(() => ok(false), (e) => strictEqual(e.code, 'KEY_UNAVAILABLE'));
      strictEqual((await v.status()).kek, 'malformed');
      await v.warm();
    }
  });

  it('a payload that is not a test key is accepted without the flag (until the check against config/server)', async () => {
    const real = newSecrets().kek;
    const v = make(false, real);
    const s = await v.status();
    ok(s.fp?.startsWith('1:'));
  });

  it('missing and malformed payloads', async () => {
    strictEqual((await make(true, undefined).status()).kek, 'missing');
    strictEqual((await make(true, '').status()).kek, 'missing');
    strictEqual((await make(true, 'kek1:1:zz').status()).kek, 'malformed');
    strictEqual((await make(true, S.uidPayload).status()).kek, 'malformed');
  });
});

describe('U7 tool.ts', () => {
  it('new-secrets, fp, backup-encode and backup-decode agree with the library', () => {
    const made = JSON.parse(run('new-secrets', '').stdout);
    const fp = JSON.parse(run('fp', JSON.stringify(made)).stdout);
    strictEqual(fp.uidKeyFp, uidKeyFp(parseUidKey(made.uid)));
    strictEqual(fp.kekFp, kekFp(parseKekRing(made.kek)[0]!));
    const text = run('backup-encode', JSON.stringify(made)).stdout.trim();
    eq(JSON.parse(run('backup-decode', text.toLowerCase() + '\n').stdout), made);
    eq(JSON.parse(run('fp', JSON.stringify({ kek: S.kekPayloadV1 })).stdout), { kekFp: S.kekFp['1'] });
  });

  it('new-secret and fp take one plain payload, for the setup script', () => {
    const uid = run('new-secret', '', 'uid');
    const kek = run('new-secret', '', 'kek');
    ok(/^uid1:[0-9a-f]{64}\n$/.test(uid.stdout));
    ok(/^kek1:1:[0-9a-f]{64}\n$/.test(kek.stdout));
    strictEqual(run('fp', uid.stdout, 'uid').stdout, uidKeyFp(parseUidKey(uid.stdout)) + '\n');
    strictEqual(run('fp', kek.stdout, 'kek').stdout, kekFp(parseKekRing(kek.stdout)[0]!) + '\n');
    strictEqual(run('fp', S.kekPayloadV1, 'kek').stdout, S.kekFp['1'] + '\n');
    strictEqual(run('fp', 'kek1:1:xyz', 'kek').code, 3);
    strictEqual(run('fp', S.uidPayload, 'kek').code, 3);
    for (const bad of [undefined, 'both']) strictEqual(run('new-secret', '', bad).code, 1);
    strictEqual(run('fp', S.uidPayload, 'both').code, 1);
  });

  it('creator-code: 26 characters a-z2-7, and the hash the function looks up', () => {
    const a = JSON.parse(run('creator-code', '').stdout);
    const b = JSON.parse(run('creator-code', '').stdout);
    ok(/^[a-z2-7]{26}$/.test(a.code));
    strictEqual(a.hash, codeHash(a.code));
    ok(a.code !== b.code);
    strictEqual(newCreatorCode((n) => new Uint8Array(n).fill(33)), 'b'.repeat(26));
    strictEqual(newCreatorCode((n) => new Uint8Array(n).fill(31)), '7'.repeat(26));
  });

  it('setup-link: the app link with {p,k,r,a,c} in base64url, checked by shape', () => {
    const f = { p: 'family-recipes-2817', k: 'AIzaSyA-fake_key_0123456789abcdefghijk', r: 'us-central1', a: '1:123456789012:android:0123456789abcdef', c: 'abcdefghijklmnopqrstuvwxyz'.slice(0, 26) };
    const r = run('setup-link', JSON.stringify(f));
    strictEqual(r.code, 0);
    const link = r.stdout.trim();
    ok(link.startsWith('https://ekros.org/app/recipe-ledger/j#rl1.'));
    const body = link.slice('https://ekros.org/app/recipe-ledger/j#rl1.'.length);
    ok(/^[A-Za-z0-9_-]+$/.test(body));
    strictEqual(Buffer.from(body, 'base64url').toString('utf8'), JSON.stringify(f));
    for (const key of Object.keys(f)) {
      const bad = run('setup-link', JSON.stringify({ ...f, [key]: 'x y' }));
      strictEqual(bad.code, 1, key);
      ok(!bad.stderr.includes('x y'));
      strictEqual(run('setup-link', JSON.stringify({ ...f, [key]: undefined })).code, 1, key);
    }
  });

  it('client-ids: the two lines of the defaults, or of the environment', () => {
    const lines = (stdout: string) => stdout.trimEnd().split('\n');
    const r = run('client-ids', '', undefined, {});
    strictEqual(r.code, 0);
    eq(lines(r.stdout), [`WEB_CLIENT_ID=${DEFAULT_WEB_CLIENT_ID}`, `ANDROID_CLIENT_IDS=${DEFAULT_ANDROID_CLIENT_IDS}`]);
    const mine = run('client-ids', '', undefined, {
      RL_WEB_CLIENT_ID: '12-web1.apps.googleusercontent.com',
      RL_ANDROID_CLIENT_IDS: ' 12-and1.apps.googleusercontent.com , 12-and2.apps.googleusercontent.com ',
    });
    eq(lines(mine.stdout), ['WEB_CLIENT_ID=12-web1.apps.googleusercontent.com', 'ANDROID_CLIENT_IDS=12-and1.apps.googleusercontent.com,12-and2.apps.googleusercontent.com']);
    eq(lines(run('client-ids', '', undefined, { RL_WEB_CLIENT_ID: '12-web1.apps.googleusercontent.com' }).stdout)[1], `ANDROID_CLIENT_IDS=${DEFAULT_ANDROID_CLIENT_IDS}`);
  });

  it('client-ids: a malformed value is exit 5 with a plain message and nothing on stdout', () => {
    const good = '12-and1.apps.googleusercontent.com';
    const cases: Array<[Record<string, string>, string]> = [
      [{ RL_WEB_CLIENT_ID: 'not a client id' }, 'RL_WEB_CLIENT_ID'],
      [{ RL_WEB_CLIENT_ID: '' }, 'RL_WEB_CLIENT_ID'],
      [{ RL_ANDROID_CLIENT_IDS: '' }, 'RL_ANDROID_CLIENT_IDS'],
      [{ RL_ANDROID_CLIENT_IDS: `${good},oops` }, 'RL_ANDROID_CLIENT_IDS'],
      [{ RL_ANDROID_CLIENT_IDS: `${good},` }, 'RL_ANDROID_CLIENT_IDS'],
      [{ RL_ANDROID_CLIENT_IDS: Array.from({ length: 6 }, () => good).join(',') }, 'RL_ANDROID_CLIENT_IDS'],
    ];
    for (const [env, name] of cases) {
      const r = run('client-ids', '', undefined, env);
      strictEqual(r.code, 5, JSON.stringify(env));
      strictEqual(r.stdout, '');
      ok(r.stderr.startsWith(name) && r.stderr.endsWith('\n'), r.stderr);
      ok(!r.stderr.includes('oops'));
    }
  });

  it('malformed input: exit 3, the reason only, nothing of the input', () => {
    const secret = `uid1:${'ab'.repeat(31)}ZZ`;
    for (const [cmd, input] of [['fp', JSON.stringify({ uid: secret })], ['backup-encode', JSON.stringify({ uid: secret, kek: S.kekPayloadV1 })], ['backup-decode', 'RLB1-ABCDE']] as const) {
      const r = run(cmd, input);
      strictEqual(r.code, 3, cmd);
      strictEqual(r.stdout, '');
      ok(/^malformed: [A-Z]+\n$/.test(r.stderr), r.stderr);
      ok(!r.stderr.includes('ab'.repeat(8)));
    }
  });

  it('usage errors: exit 1', () => {
    for (const [cmd, input] of [[undefined, ''], ['nope', ''], ['fp', 'not json'], ['fp', '[]'], ['fp', '{}'], ['backup-encode', JSON.stringify({ uid: S.uidPayload })]] as const) {
      strictEqual(run(cmd, input).code, 1, `${cmd} ${input}`);
    }
  });

  it('check-wraps counts and says why, never prints keys', () => {
    const w = (f: string) => json(`${K}wrap/${f}.json`);
    const g0 = w('g0_v1');
    const bad = json(`${K}invalid/tag_flipped.json`);
    const wraps = [
      { lib: g0.lib, gen: 0, kekVersion: 1, w: hex(g0.w).toString('base64') },
      { lib: g0.lib, gen: 1, kekVersion: 1, w: hex(w('g1_v1').w).toString('base64') },
      { lib: bad.lib, gen: 0, kekVersion: 1, w: hex(bad.w).toString('base64') },
      { lib: g0.lib, gen: 2, kekVersion: 1 },
    ];
    const r = run('check-wraps', JSON.stringify({ kek: S.kekPayloadRing, wraps }));
    strictEqual(r.code, 4);
    eq(JSON.parse(r.stdout), { ok: 2, failed: 2, reasons: { auth: 1, missing: 1 } });
    ok(!r.stdout.includes(g0.key));
    const clean = run('check-wraps', JSON.stringify({ kek: S.kekPayloadRing, wraps: wraps.slice(0, 2) }));
    strictEqual(clean.code, 0);
    eq(JSON.parse(clean.stdout), { ok: 2, failed: 0, reasons: {} });
  });

  it('as a command: reads stdin, writes the answer, nothing else', () => {
    const tool = join(VECTORS, '..', '..', 'functions', 'src', 'keys', 'tool.ts');
    const out = execFileSync(process.execPath, [tool, 'fp'], { input: JSON.stringify({ kek: S.kekPayloadV1 }) }).toString();
    strictEqual(out, JSON.stringify({ kekFp: S.kekFp['1'] }) + '\n');
    const fail = spawnSync(process.execPath, [tool, 'fp'], { input: JSON.stringify({ uid: 'uid1:nothex' }) });
    strictEqual(fail.status, 3);
    strictEqual(fail.stdout.toString(), '');
    strictEqual(fail.stderr.toString(), 'malformed: HEX\n');
    const none = spawnSync(process.execPath, [tool], { input: '' });
    strictEqual(none.status, 1);
    const ids = spawnSync(process.execPath, [tool, 'client-ids'], { env: { ...process.env, RL_WEB_CLIENT_ID: 'x' } });
    strictEqual(ids.status, 5);
    strictEqual(ids.stdout.toString(), '');
    const env = { ...process.env };
    delete env['RL_WEB_CLIENT_ID'];
    delete env['RL_ANDROID_CLIENT_IDS'];
    const plain = execFileSync(process.execPath, [tool, 'client-ids'], { env }).toString();
    strictEqual(plain, `WEB_CLIENT_ID=${DEFAULT_WEB_CLIENT_ID}\nANDROID_CLIENT_IDS=${DEFAULT_ANDROID_CLIENT_IDS}\n`);
  });
});

describe('E13b backup and restore of the secrets', () => {
  it('string -> payloads equal the originals, and so do the fingerprints', () => {
    for (const made of [newSecrets(), { uid: S.uidPayload, kek: S.kekPayloadRing }]) {
      const text = encodeBackup({ uidKey: parseUidKey(made.uid), keks: parseKekRing(made.kek) });
      const back = decodeBackup(text);
      strictEqual(formatUidKey(back.uidKey), made.uid);
      strictEqual(formatKekRing(back.keks), made.kek);
      strictEqual(uidKeyFp(back.uidKey), uidKeyFp(parseUidKey(made.uid)));
      strictEqual(kekFp(back.keks[0]!), kekFp(parseKekRing(made.kek)[0]!));
    }
  });
});
