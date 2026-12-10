// Independent Node implementation of the app's wire v1 (D28) and canonical JSON (D23), used only to check the vectors.
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export const VECTORS = join(import.meta.dirname, '..', '..', 'vectors');

export const sha256 = (b: Uint8Array | string): string => createHash('sha256').update(b).digest('hex');
export const bytes = (rel: string): Buffer => readFileSync(join(VECTORS, rel));
export const json = (rel: string): any => JSON.parse(bytes(rel).toString('utf8'));

export function list(rel: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(relative(join(VECTORS, rel), p).split(sep).join('/'));
    }
  };
  walk(join(VECTORS, rel));
  return out;
}

export function sortKeysDeep(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeysDeep);
  if (v !== null && typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) o[k] = sortKeysDeep((v as Record<string, unknown>)[k]);
    return o;
  }
  return v;
}

export const canonical = (text: string): string => JSON.stringify(sortKeysDeep(JSON.parse(text)));

export class WireError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

export const kAead = (k: Buffer): Buffer => Buffer.from(hkdfSync('sha256', k, Buffer.alloc(0), 'rl1 aead', 32));

export type Parts = { kind: string; lib: string; dev?: string; seq?: number; memberId?: string; imageId?: string };

export function aadOf(gen: number, p: Parts): string {
  const tail = p.kind === 'chunk' ? [p.dev, p.seq] : p.kind === 'member' ? [p.memberId] : p.kind === 'blob' ? [p.imageId] : [];
  return ['rl1', p.kind, gen, p.lib, ...tail].join('|');
}

// sealed = ver(1) | gen(4, big-endian) | nonce(12) | ciphertext | tag(16)
export function seal(plain: Buffer, nonce: Buffer, gen: number, key: Buffer, p: Parts): Buffer {
  const head = Buffer.alloc(5);
  head[0] = 1;
  head.writeUInt32BE(gen, 1);
  const c = createCipheriv('aes-256-gcm', kAead(key), nonce);
  c.setAAD(Buffer.from(aadOf(gen, p)));
  return Buffer.concat([head, nonce, c.update(plain), c.final(), c.getAuthTag()]);
}

export function open(sealed: Buffer, keys: Map<number, Buffer>, p: Parts): Buffer {
  if (sealed.length < 33) throw new WireError('MALFORMED');
  if (sealed[0] === 0) throw new WireError('MALFORMED');
  if (sealed[0] !== 1) throw new WireError('UNSUPPORTED_VERSION');
  const gen = sealed.readUInt32BE(1);
  if (gen >= 0x80000000) throw new WireError('MALFORMED');
  const key = keys.get(gen);
  if (!key) throw new WireError('UNKNOWN_GEN');
  try {
    const d = createDecipheriv('aes-256-gcm', kAead(key), sealed.subarray(5, 17));
    d.setAAD(Buffer.from(aadOf(gen, p)));
    d.setAuthTag(sealed.subarray(sealed.length - 16));
    const plain = Buffer.concat([d.update(sealed.subarray(17, sealed.length - 16)), d.final()]);
    if (p.kind === 'blob' && sha256(plain) !== p.imageId) throw new WireError('CONTENT_MISMATCH');
    return plain;
  } catch (e) {
    if (e instanceof WireError) throw e;
    throw new WireError('AUTH_FAILED');
  }
}

export const blobId = (kBlobId: Buffer, lib: string, imageId: string): string =>
  createHmac('sha256', kBlobId).update(`rl1|blob-id|${lib}|${imageId}`).digest('hex');
