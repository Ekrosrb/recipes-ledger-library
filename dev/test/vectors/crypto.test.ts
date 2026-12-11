import { createHmac, hkdfSync } from 'node:crypto';
import { deepStrictEqual, ok, strictEqual, throws } from 'node:assert/strict';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { blobId, bytes, json, list } from './files.ts';
import { kAead, open, seal, WireError, type Parts } from '../../../functions/src/crypto/wire-v1.ts';

const C = 'crypto/v1/';
const hex = (s: string) => Buffer.from(s, 'hex');
const K = json(C + 'keys.json');
const keys = new Map<number, Buffer>(K.keys.map((e: any) => [e.gen, hex(e.k)]));
const parts = (v: any): Parts => ({ kind: v.kind, lib: v.lib, dev: v.dev, seq: v.seq, memberId: v.memberId, imageId: v.imageId });

test('V6 hkdf: RFC 5869 vectors (prk and okm)', () => {
  for (const v of json(C + 'hkdf/rfc5869.json')) {
    const salt = hex(v.salt);
    strictEqual(createHmac('sha256', salt).update(hex(v.ikm)).digest('hex'), v.prk);
    strictEqual(Buffer.from(hkdfSync('sha256', hex(v.ikm), salt, hex(v.info), v.length)).toString('hex'), v.okm);
  }
});

test('V6 keys: derived kAead and kBlobId', () => {
  for (const e of K.keys) strictEqual(kAead(hex(e.k)).toString('hex'), e.kAead);
  const k0 = keys.get(0)!;
  strictEqual(Buffer.from(hkdfSync('sha256', k0, Buffer.alloc(0), K.infoBlobId, 32)).toString('hex'), K.kBlobId);
});

test('V7 seal: re-seal is byte-equal, open returns the plaintext', () => {
  const files = list(C + 'seal');
  strictEqual(files.length, 8);
  for (const f of files) {
    const v = json(`${C}seal/${f}`);
    const plain = v.plaintextFile ? bytes(v.plaintextFile) : hex(v.plaintext);
    const p = parts(v);
    strictEqual(seal(plain, hex(v.nonce), v.gen, keys.get(v.gen)!, p).toString('hex'), v.sealed, f);
    strictEqual(Buffer.compare(open(hex(v.sealed), keys, p), plain), 0, f);
  }
});

test('V7 seal: chunk_basic_g0 plaintext is the gzip of sync/v1 basic.json', () => {
  const v = json(C + 'seal/chunk_basic_g0.json');
  const plain = open(hex(v.sealed), keys, parts(v));
  strictEqual(Buffer.compare(plain, bytes('sync/v1/chunks/basic.json.gz')), 0);
  strictEqual(Buffer.compare(gunzipSync(plain), bytes('sync/v1/chunks/basic.json')), 0);
});

test('V7 seal: stored AAD equals the rebuilt AAD', () => {
  for (const f of list(C + 'seal')) {
    const v = json(`${C}seal/${f}`);
    const tail = v.kind === 'chunk' ? [v.dev, v.seq] : v.kind === 'member' ? [v.memberId] : v.kind === 'blob' ? [v.imageId] : [];
    strictEqual(v.aad, ['rl1', v.kind, v.gen, v.lib, ...tail].join('|'), f);
  }
});

test('V8 blobid: HMAC over lib and image id', () => {
  for (const f of list(C + 'blobid')) {
    const v = json(`${C}blobid/${f}`);
    strictEqual(blobId(hex(K.kBlobId), v.lib, v.imageId), v.blobId, f);
  }
});

test('V8 invalid: same error class as the app', () => {
  const files = list(C + 'invalid');
  strictEqual(files.length, 14);
  for (const f of files) {
    const v = json(`${C}invalid/${f}`);
    throws(() => open(hex(v.sealed), keys, parts(v)), (e) => e instanceof WireError && e.code === v.error, f);
  }
  const classes = new Set(files.map((f) => json(`${C}invalid/${f}`).error));
  deepStrictEqual(classes, new Set(['AUTH_FAILED', 'UNKNOWN_GEN', 'UNSUPPORTED_VERSION', 'MALFORMED', 'CONTENT_MISMATCH']));
});

test('U1 version byte: 0x00 and 0xFF are malformed, 0x02-0xFE are unsupported', () => {
  const v = json(C + 'seal/chunk_basic_g0.json');
  const sealed = hex(v.sealed);
  for (const [b, code] of [[0x00, 'MALFORMED'], [0xff, 'MALFORMED'], [0x02, 'UNSUPPORTED_VERSION'], [0xfe, 'UNSUPPORTED_VERSION']] as const) {
    const bad = Buffer.from(sealed);
    bad[0] = b;
    throws(() => open(bad, keys, parts(v)), (e) => e instanceof WireError && e.code === code, `0x${b.toString(16)}`);
  }
});
