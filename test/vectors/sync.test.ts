import { deepStrictEqual, ok, strictEqual, throws } from 'node:assert/strict';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { bytes, canonical, json, list, sha256 } from './wire-v1.ts';

type Entry = { file: string; kind: string; sha256: string };
const SYNC = 'sync/v1/';
const checks: Array<[string, string]> = [['sync/v1', 'sync'], ['crypto/v1', 'crypto']];

for (const [dir, name] of checks) {
  test(`V1 ${name}: manifest lists every file, hashes match, pinned in SOURCE.json`, () => {
    const manifest: Entry[] = json(`${dir}/manifest.json`);
    const listed = manifest.map((e) => e.file).sort();
    deepStrictEqual(listed, list(dir).filter((f) => f !== 'manifest.json'));
    for (const e of manifest) strictEqual(sha256(bytes(`${dir}/${e.file}`)), e.sha256, e.file);
    strictEqual(json('SOURCE.json').manifests[name], sha256(bytes(`${dir}/manifest.json`)));
  });
}

test('V1 SOURCE.json: pinned commit and copy date', () => {
  const s = json('SOURCE.json');
  ok(/^[0-9a-f]{40}$/.test(s.commit) && s.commit.startsWith(s.ref));
  ok(/^\d{4}-\d{2}-\d{2}$/.test(s.copiedAt));
});

const chunks = list(SYNC + 'chunks').filter((f) => f.endsWith('.json') && !f.endsWith('.header.json'));
const canonicalFiles = [...chunks.map((f) => 'chunks/' + f), ...list(SYNC + 'ops').map((f) => 'ops/' + f)];

test('V2 chunks and ops are canonical JSON (sorted keys, minimal)', () => {
  ok(canonicalFiles.length > 10);
  for (const f of canonicalFiles) {
    const text = bytes(SYNC + f).toString('utf8');
    strictEqual(canonical(text), text, f);
  }
});

const lastOf = (a: any[]) => a[a.length - 1];
function headerMatches(base: string): boolean {
  const chunk = json(`${SYNC}${base}.json`);
  const h = json(`${SYNC}${base}.header.json`);
  const dev = chunk.dev;
  return (
    h.lib === chunk.lib && h.dev === dev && h.seq === chunk.seq && h.n === chunk.ops.length &&
    h.from === `${chunk.ops[0].h}.${dev}` && h.to === `${lastOf(chunk.ops).h}.${dev}`
  );
}

test('V3 chunks: gunzip equals the json, header equals the chunk', () => {
  for (const f of chunks) {
    const base = 'chunks/' + f.replace(/\.json$/, '');
    strictEqual(Buffer.compare(gunzipSync(bytes(`${SYNC}${base}.json.gz`)), bytes(`${SYNC}${base}.json`)), 0, base);
    ok(headerMatches(base), base);
  }
});

test('V3 invalid: header_count, header_seq, header_to do not match their chunk', () => {
  for (const n of ['header_count', 'header_seq', 'header_to']) ok(!headerMatches(`invalid/${n}`), n);
});

test('V4 hlc/order: strings ascending, packed = ms * 65536 + counter, non-decreasing', () => {
  const rows: Array<{ hlc: string; packed: string }> = json(SYNC + 'hlc/order.json');
  let prev = -1n;
  let prevHlc = '';
  for (const { hlc, packed } of rows) {
    const [ms, counter] = hlc.split('.');
    const p = (BigInt('0x' + ms) << 16n) | BigInt('0x' + counter);
    strictEqual(p.toString(), packed, hlc);
    ok(p >= prev && hlc > prevHlc, hlc);
    prev = p;
    prevHlc = hlc;
  }
});

test('V5 invalid: duplicate_key, float_seq, exponent_seq are not canonical', () => {
  for (const n of ['duplicate_key', 'float_seq', 'exponent_seq']) {
    const text = bytes(`${SYNC}invalid/${n}.json`).toString('utf8');
    ok(canonical(text) !== text, n);
  }
});

test('V5 invalid: the other cases exist with a header (hash only; Node does not validate ops)', () => {
  const names = list(SYNC + 'invalid').filter((f) => !f.endsWith('.header.json'));
  strictEqual(names.length, 11);
  for (const f of names) ok(list(SYNC + 'invalid').includes(f.replace(/\.json$/, '.header.json')), f);
  throws(() => JSON.parse(bytes(`${SYNC}invalid/truncated.json`).toString("utf8")));
});
