// Writes vectors/keys/v1/ (D35 §12). The files are TEST ONLY: the keys in them are published.
//   KEY_VECTORS_WRITE=1 node scripts/dev/gen-key-vectors.ts
// Without KEY_VECTORS_WRITE it does nothing. The test reads generate() and compares it with the files on disk,
// so a change in the formats shows up as a diff of the committed files.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { aadOf } from '../../functions/src/crypto/wire-v1.ts';
import {
  decodeBackup,
  encodeBackup,
  formatKekRing,
  formatUidKey,
  kekFp,
  parseKekRing,
  parseUidKey,
  SecretError,
  uidKeyFp,
  type KekEntry,
} from '../../functions/src/keys/secrets.ts';
import { wrapKey } from '../../functions/src/keys/wrap.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DIR = join(ROOT, 'vectors', 'keys', 'v1');

const seq = (first: number): Buffer => Buffer.from(Array.from({ length: 32 }, (_, i) => first + i));
const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');

export const TEST = {
  uidKey: seq(0xa0),
  keks: [
    { version: 1, key: seq(0x80) },
    { version: 2, key: seq(0xc0) },
  ] as KekEntry[],
};

// Library keys and the library id come from the app's crypto/v1 vectors.
const cryptoKeys = JSON.parse(readFileSync(join(ROOT, 'vectors', 'crypto', 'v1', 'keys.json'), 'utf8')) as {
  lib: string;
  keys: Array<{ gen: number; k: string }>;
};
const LIB = cryptoKeys.lib;
const OTHER_LIB = 'a'.repeat(26);
const libKey = (g: number): Buffer => Buffer.from(cryptoKeys.keys.find((k) => k.gen === g)!.k, 'hex');
const kek = (v: number): KekEntry => TEST.keks.find((e) => e.version === v)!;

export type Files = Map<string, string>;

const canon = (v: unknown): string => JSON.stringify(sortDeep(v));
function sortDeep(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortDeep);
  if (v !== null && typeof v === 'object') {
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortDeep((v as Record<string, unknown>)[k])]));
  }
  return v;
}
const pretty = (v: unknown): string => JSON.stringify(v, null, 2) + '\n';

export function generate(): Files {
  const files: Files = new Map();

  // secrets.json
  const uidText = formatUidKey(TEST.uidKey);
  files.set(
    'secrets.json',
    pretty({
      note: 'TEST ONLY. These keys are published. The function refuses them outside the emulator.',
      uidKey: hex(TEST.uidKey),
      uidPayload: uidText,
      uidKeyFp: uidKeyFp(TEST.uidKey),
      kek: { 1: hex(kek(1).key), 2: hex(kek(2).key) },
      kekPayloadV1: formatKekRing([kek(1)]),
      kekPayloadRing: formatKekRing([kek(2), kek(1)]),
      kekFp: { 1: kekFp(kek(1)), 2: kekFp(kek(2)) },
    }),
  );

  // wrap/*.json: fixed nonce, so the bytes are the same on every run
  const wrapOf = (name: string, g: number, version: number, fill: number): void => {
    const nonce = Buffer.alloc(12, fill);
    const w = wrapKey(kek(version), libKey(g), LIB, g, nonce);
    files.set(
      `wrap/${name}.json`,
      pretty({
        lib: LIB, gen: g, kekVersion: version, kek: hex(kek(version).key), nonce: hex(nonce), key: hex(libKey(g)),
        aad: aadOf(version, { kind: 'wrap', lib: LIB, g }), w: hex(w),
      }),
    );
  };
  wrapOf('g0_v1', 0, 1, 1);
  wrapOf('g1_v1', 1, 1, 2);
  wrapOf('g0_v2', 0, 2, 3);

  // invalid/*.json: what the vault must refuse, and why
  const good = wrapKey(kek(1), libKey(0), LIB, 0, Buffer.alloc(12, 1));
  const bad = (name: string, o: { lib?: string; gen?: number; kekVersion: number; w: Buffer; reason: string }): void => {
    files.set(
      `invalid/${name}.json`,
      pretty({ lib: o.lib ?? LIB, gen: o.gen ?? 0, kekVersion: o.kekVersion, w: hex(o.w), reason: o.reason }),
    );
  };
  const flip = (b: Buffer, at: number): Buffer => Buffer.from(b.map((x, i) => (i === at ? x ^ 1 : x)));
  bad('wrong_lib', { lib: OTHER_LIB, kekVersion: 1, w: good, reason: 'auth' });
  bad('wrong_gen', { gen: 1, kekVersion: 1, w: good, reason: 'auth' });
  bad('field_mismatch', { kekVersion: 2, w: good, reason: 'mismatch' });
  bad('unknown_kek', {
    kekVersion: 3, w: wrapKey({ version: 3, key: seq(0xe0) }, libKey(0), LIB, 0, Buffer.alloc(12, 4)), reason: 'unknownKek',
  });
  bad('tag_flipped', { kekVersion: 1, w: flip(good, good.length - 1), reason: 'auth' });
  bad('len_64', { kekVersion: 1, w: good.subarray(0, 64), reason: 'malformed' });
  bad('ver_ff', { kekVersion: 1, w: Buffer.concat([Buffer.from([0xff]), good.subarray(1)]), reason: 'malformed' });
  bad('plain_31', { kekVersion: 1, w: wrapKey(kek(1), libKey(0).subarray(0, 31), LIB, 0, Buffer.alloc(12, 5)), reason: 'malformed' });

  // payload.json
  const t = (kind: 'uid' | 'kek', text: string, expect: { ok: unknown } | { error: string }): unknown => ({ kind, text, ...expect });
  const k1 = hex(kek(1).key);
  const k2 = hex(kek(2).key);
  files.set(
    'payload.json',
    pretty([
      t('uid', uidText, { ok: { key: hex(TEST.uidKey) } }),
      t('uid', `  ${uidText}\n`, { ok: { key: hex(TEST.uidKey) } }),
      t('kek', `kek1:1:${k1}`, { ok: { ring: [{ version: 1, key: k1 }] } }),
      t('kek', `kek1:1:${k1}\n`, { ok: { ring: [{ version: 1, key: k1 }] } }),
      t('kek', `kek1:2:${k2},1:${k1}`, { ok: { ring: [{ version: 2, key: k2 }, { version: 1, key: k1 }] } }),
      t('uid', '', { error: 'EMPTY' }),
      t('kek', `uid1:${hex(TEST.uidKey)}`, { error: 'PREFIX' }),
      t('uid', `kek1:1:${k1}`, { error: 'PREFIX' }),
      t('uid', `uid2:${hex(TEST.uidKey)}`, { error: 'PREFIX' }),
      t('uid', `uid1:${hex(TEST.uidKey).toUpperCase()}`, { error: 'HEX' }),
      t('uid', `uid1:${hex(TEST.uidKey).slice(0, 62)}`, { error: 'LENGTH' }),
      t('uid', `uid1:${hex(TEST.uidKey)}00`, { error: 'LENGTH' }),
      t('kek', `kek1:0:${k1}`, { error: 'VERSION' }),
      t('kek', `kek1:01:${k1}`, { error: 'VERSION' }),
      t('kek', `kek1:2147483648:${k1}`, { error: 'VERSION' }),
      t('kek', `kek1:1:${k1},1:${k2}`, { error: 'DUPLICATE' }),
      t('kek', `kek1:1:${k1},2:${k2},3:${k1},4:${k2},5:${k1}`, { error: 'COUNT' }),
      t('kek', `kek1:1:${k1.slice(0, 62)}`, { error: 'LENGTH' }),
    ]),
  );

  // backup.json
  const one = { uidKey: TEST.uidKey, keks: [kek(1)] };
  const two = { uidKey: TEST.uidKey, keks: [kek(2), kek(1)] };
  const withBytes = (f: (b: Buffer) => Buffer): string => {
    // a string whose bytes are made by hand, with a correct check unless the case says otherwise
    return encodeRaw(f);
  };
  function encodeRaw(f: (b: Buffer) => Buffer): string {
    const body = f(Buffer.from(encodeBytes(one)));
    return toText(Buffer.concat([body, createHash('sha256').update(body).digest().subarray(0, 4)]));
  }
  const goodText = encodeBackup(one);
  const body = goodText.replace(/-/g, '').slice(4);
  const swap = (s: string, i: number): string => s.slice(0, i) + s[i + 1] + s[i] + s.slice(i + 2);
  const mid = Math.floor(body.length / 2);
  const typoChar = body[mid] === 'A' ? 'B' : 'A';
  const prefixed = (s: string): string => `RLB1-${s.match(/.{1,5}/g)!.join('-')}`;
  files.set(
    'backup.json',
    pretty({
      valid: [one, two].map((s) => ({
        uidKey: hex(s.uidKey), keks: s.keks.map((e) => ({ version: e.version, key: hex(e.key) })), string: encodeBackup(s),
      })),
      bad: [
        { name: 'typo', string: prefixed(body.slice(0, mid) + typoChar + body.slice(mid + 1)), error: 'CHECK' },
        { name: 'swapped_chars', string: prefixed(swap(body, mid)), error: 'CHECK' },
        { name: 'wrong_prefix', string: `RLB2-${goodText.slice(5)}`, error: 'PREFIX' },
        { name: 'no_prefix', string: goodText.slice(5), error: 'PREFIX' },
        { name: 'bad_char', string: prefixed(body.slice(0, mid) + '1' + body.slice(mid + 1)), error: 'ENCODING' },
        { name: 'truncated', string: prefixed(shortBytes(one)), error: 'LENGTH' },
        { name: 'format_2', string: withBytes((b) => Buffer.concat([Buffer.from([2]), b.subarray(1, b.length - 4)])), error: 'FORMAT' },
        { name: 'n_0', string: withBytes((b) => Buffer.concat([b.subarray(0, 33), Buffer.from([0])])), error: 'ENTRIES' },
        { name: 'n_5', string: withBytes((b) => Buffer.concat([b.subarray(0, 33), Buffer.from([5]), ...Array.from({ length: 5 }, (_, i) => entry(i + 1))])), error: 'ENTRIES' },
        { name: 'duplicate_version', string: withBytes((b) => Buffer.concat([b.subarray(0, 33), Buffer.from([2]), entry(1), entry(1)])), error: 'ENTRIES' },
        { name: 'version_0', string: withBytes((b) => Buffer.concat([b.subarray(0, 33), Buffer.from([1]), entry(0)])), error: 'ENTRIES' },
        { name: 'empty', string: '', error: 'PREFIX' },
      ],
    }),
  );

  // manifest.json: every other file, sorted, canonical
  const manifest = [...files.keys()].sort().map((file) => ({ file, sha256: createHash('sha256').update(files.get(file)!).digest('hex') }));
  files.set('manifest.json', canon(manifest));

  // the generator must agree with the code it describes
  for (const f of ['one', 'two'] as const) {
    const s = f === 'one' ? one : two;
    const back = decodeBackup(encodeBackup(s));
    if (hex(back.uidKey) !== hex(s.uidKey) || formatKekRing(back.keks) !== formatKekRing(s.keks)) throw new Error('backup round trip');
  }
  parseUidKey(uidText);
  parseKekRing(formatKekRing(TEST.keks));
  for (const b of JSON.parse(files.get('backup.json')!).bad as Array<{ name: string; string: string; error: string }>) {
    try {
      decodeBackup(b.string);
      throw new Error(`${b.name}: decoded`);
    } catch (e) {
      if (!(e instanceof SecretError) || e.reason !== b.error) throw new Error(`${b.name}: expected ${b.error}, got ${(e as Error).message}`);
    }
  }
  return files;

  // -- helpers kept below so the data above reads first --
  function entry(version: number): Buffer {
    const v = Buffer.alloc(4);
    v.writeUInt32BE(version);
    return Buffer.concat([v, seq(0x10)]);
  }
}

// raw layout of one backup, to build wrong ones by hand (same layout as D35 §10)
function encodeBytes(s: { uidKey: Buffer; keks: KekEntry[] }): Buffer {
  const rows = s.keks.map((e) => {
    const v = Buffer.alloc(4);
    v.writeUInt32BE(e.version);
    return Buffer.concat([v, e.key]);
  });
  const body = Buffer.concat([Buffer.from([1]), s.uidKey, Buffer.from([s.keks.length]), ...rows]);
  return Buffer.concat([body, createHash('sha256').update(body).digest().subarray(0, 4)]);
}

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function toText(b: Buffer): string {
  let bits = '';
  for (const x of b) bits += x.toString(2).padStart(8, '0');
  while (bits.length % 5) bits += '0';
  let out = '';
  for (let i = 0; i < bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5), 2)];
  return `RLB1-${out.match(/.{1,5}/g)!.join('-')}`;
}

/** Valid base32 of the first 69 bytes of a good backup: complete bytes, too short for n = 1. */
function shortBytes(s: { uidKey: Buffer; keks: KekEntry[] }): string {
  return toText(encodeBytes(s).subarray(0, 69)).slice(5).replace(/-/g, '');
}

export function write(): void {
  rmSync(DIR, { recursive: true, force: true });
  for (const [file, text] of generate()) {
    const p = join(DIR, file);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, text);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.env['KEY_VECTORS_WRITE'] === '1') {
    write();
    console.log(`wrote ${DIR}`);
  } else {
    console.log('nothing written: set KEY_VECTORS_WRITE=1');
  }
}
