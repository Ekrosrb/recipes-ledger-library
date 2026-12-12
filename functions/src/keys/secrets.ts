// The two secrets of a project, their text form, fingerprints and the backup string (D35 §3, §8, §10).
// Pure functions on node:crypto. The scripts reach them through tool.ts, so there is one implementation.
import { createHash, createHmac, randomBytes } from 'node:crypto';

export type SecretReason =
  | 'EMPTY'
  | 'PREFIX'
  | 'HEX'
  | 'LENGTH'
  | 'VERSION'
  | 'DUPLICATE'
  | 'COUNT'
  | 'ENCODING'
  | 'FORMAT'
  | 'CHECK'
  | 'ENTRIES';

/** A secret or backup string was not valid. `reason` says why and never contains the input. */
export class SecretError extends Error {
  readonly reason: SecretReason;
  constructor(reason: SecretReason) {
    super(reason);
    this.reason = reason;
  }
}

export interface KekEntry {
  version: number;
  key: Buffer;
}

export const MAX_KEK_ENTRIES = 4;
const MAX_VERSION = 2 ** 31 - 1;
const KEY_LEN = 32;

// ---- payload text (§3) ----

function hexKey(s: string): Buffer {
  if (!/^[0-9a-f]+$/.test(s)) throw new SecretError('HEX');
  if (s.length !== KEY_LEN * 2) throw new SecretError('LENGTH');
  return Buffer.from(s, 'hex');
}

function versionOf(s: string): number {
  if (!/^[1-9][0-9]*$/.test(s) || s.length > 10) throw new SecretError('VERSION');
  const v = Number(s);
  if (v > MAX_VERSION) throw new SecretError('VERSION');
  return v;
}

function checkRing(ring: readonly KekEntry[]): void {
  if (ring.length < 1 || ring.length > MAX_KEK_ENTRIES) throw new SecretError('COUNT');
  const seen = new Set<number>();
  for (const e of ring) {
    if (!Number.isInteger(e.version) || e.version < 1 || e.version > MAX_VERSION) throw new SecretError('VERSION');
    if (e.key.length !== KEY_LEN) throw new SecretError('LENGTH');
    if (seen.has(e.version)) throw new SecretError('DUPLICATE');
    seen.add(e.version);
  }
}

/** `uid1:<64 hex>` -> the 32 key bytes. */
export function parseUidKey(text: string): Buffer {
  const t = text.trim();
  if (t === '') throw new SecretError('EMPTY');
  if (!t.startsWith('uid1:')) throw new SecretError('PREFIX');
  return hexKey(t.slice(5));
}

/** `kek1:<ver>:<64 hex>[,<ver>:<64 hex>...]` -> the ring, in text order. The first entry wraps new keys. */
export function parseKekRing(text: string): KekEntry[] {
  const t = text.trim();
  if (t === '') throw new SecretError('EMPTY');
  if (!t.startsWith('kek1:')) throw new SecretError('PREFIX');
  const parts = t.slice(5).split(',');
  if (parts.length > MAX_KEK_ENTRIES) throw new SecretError('COUNT');
  const ring: KekEntry[] = parts.map((p) => {
    const bits = p.split(':');
    if (bits.length !== 2) throw new SecretError('VERSION');
    return { version: versionOf(bits[0]!), key: hexKey(bits[1]!) };
  });
  checkRing(ring);
  return ring;
}

export const formatUidKey = (key: Uint8Array): string => `uid1:${Buffer.from(key).toString('hex')}`;

export function formatKekRing(ring: readonly KekEntry[]): string {
  checkRing(ring);
  return `kek1:${ring.map((e) => `${e.version}:${e.key.toString('hex')}`).join(',')}`;
}

/** Fresh secrets for setup: payload texts of a new uid key and a KEK ring of version 1. */
export function newSecrets(random: (n: number) => Uint8Array = randomBytes): { uid: string; kek: string } {
  return {
    uid: formatUidKey(random(KEY_LEN)),
    kek: formatKekRing([{ version: 1, key: Buffer.from(random(KEY_LEN)) }]),
  };
}

// ---- fingerprints (§8): one way, safe to publish ----

const fp16 = (key: Uint8Array, message: string): string => createHmac('sha256', key).update(message).digest('hex').slice(0, 16);

export const uidKeyFp = (uidKey: Uint8Array): string => fp16(uidKey, 'rl1|fp|uid');

/** `<ver>:<16 hex>` of one ring entry (the newest one is stored in config/server). */
export const kekFp = (e: KekEntry): string => `${e.version}:${fp16(e.key, `rl1|fp|kek|${e.version}`)}`;

// ---- backup string (§10) ----

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const PREFIX = 'RLB1';

export function base32(b: Uint8Array): string {
  let out = '';
  let acc = 0;
  let bits = 0;
  for (const x of b) {
    acc = (acc << 8) | x;
    bits += 8;
    while (bits >= 5) {
      out += B32[(acc >>> (bits - 5)) & 31];
      bits -= 5;
    }
    acc &= (1 << bits) - 1;
  }
  if (bits > 0) out += B32[(acc << (5 - bits)) & 31];
  return out;
}

function unbase32(s: string): Buffer {
  const out: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const c of s) {
    const v = B32.indexOf(c);
    if (v < 0) throw new SecretError('ENCODING');
    acc = (acc << 5) | v;
    bits += 5;
    if (bits >= 8) {
      out.push((acc >>> (bits - 8)) & 255);
      bits -= 8;
    }
    acc &= (1 << bits) - 1;
  }
  if (acc !== 0) throw new SecretError('ENCODING'); // leftover bits must be zero
  return Buffer.from(out);
}

const check4 = (b: Uint8Array): Buffer => createHash('sha256').update(b).digest().subarray(0, 4);

export interface Secrets {
  uidKey: Buffer;
  keks: KekEntry[];
}

/** format 0x01 | uid key (32) | n | n x (version u32 BE + key 32) | check (4). */
export function backupBytes(s: Secrets): Buffer {
  if (s.uidKey.length !== KEY_LEN) throw new SecretError('LENGTH');
  checkRing(s.keks);
  const head = Buffer.concat([Buffer.from([1]), s.uidKey, Buffer.from([s.keks.length])]);
  const rows = s.keks.map((e) => {
    const v = Buffer.alloc(4);
    v.writeUInt32BE(e.version);
    return Buffer.concat([v, e.key]);
  });
  const body = Buffer.concat([head, ...rows]);
  return Buffer.concat([body, check4(body)]);
}

export function backupFromBytes(b: Buffer): Secrets {
  if (b.length < 1 + KEY_LEN + 1 + 4) throw new SecretError('LENGTH');
  if (b[0] !== 1) throw new SecretError('FORMAT');
  const n = b[1 + KEY_LEN]!;
  if (n < 1 || n > MAX_KEK_ENTRIES) throw new SecretError('ENTRIES');
  if (b.length !== 1 + KEY_LEN + 1 + 36 * n + 4) throw new SecretError('LENGTH');
  const body = b.subarray(0, b.length - 4);
  if (!check4(body).equals(b.subarray(b.length - 4))) throw new SecretError('CHECK');
  const keks: KekEntry[] = [];
  for (let i = 0; i < n; i++) {
    const at = 1 + KEY_LEN + 1 + 36 * i;
    keks.push({ version: b.readUInt32BE(at), key: Buffer.from(b.subarray(at + 4, at + 36)) });
  }
  try {
    checkRing(keks);
  } catch {
    throw new SecretError('ENTRIES');
  }
  return { uidKey: Buffer.from(b.subarray(1, 1 + KEY_LEN)), keks };
}

/** `RLB1-` and the base32 text in groups of 5. */
export function encodeBackup(s: Secrets): string {
  const text = base32(backupBytes(s));
  return `${PREFIX}-${text.match(/.{1,5}/g)!.join('-')}`;
}

/** Ignores case, spaces and dashes. */
export function decodeBackup(text: string): Secrets {
  const t = text.replace(/[\s-]/g, '').toUpperCase();
  if (!t.startsWith(PREFIX)) throw new SecretError('PREFIX');
  return backupFromBytes(unbase32(t.slice(PREFIX.length)));
}
