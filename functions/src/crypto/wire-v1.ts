// Wire v1 (D28): the sealed format of chunks, member names, blobs, meta and key wraps.
//   sealed = ver(1) | gen(4, big-endian) | nonce(12) | ciphertext | tag(16)
// `gen` is the generation of the sealing key: a library key for data, the KEK version for a wrap.
// An independent Node implementation of the app's Java codec, checked against the shared vectors.
import { createCipheriv, createDecipheriv, createHash, hkdfSync } from 'node:crypto';

export type WireErrorCode = 'MALFORMED' | 'UNSUPPORTED_VERSION' | 'UNKNOWN_GEN' | 'AUTH_FAILED' | 'CONTENT_MISMATCH';

export class WireError extends Error {
  readonly code: WireErrorCode;
  constructor(code: WireErrorCode) {
    super(code);
    this.code = code;
  }
}

export const NONCE_LEN = 12;
export const TAG_LEN = 16;
/** ver + gen + nonce + tag: a sealed empty plaintext */
export const MIN_SEALED = 1 + 4 + NONCE_LEN + TAG_LEN;

export const kAead = (k: Uint8Array): Buffer => Buffer.from(hkdfSync('sha256', k, Buffer.alloc(0), 'rl1 aead', 32));

// `wrap`: a library key sealed with the KEK. `g` is the library key generation it holds.
export type Parts = {
  kind: string;
  lib: string;
  dev?: string | undefined;
  seq?: number | undefined;
  memberId?: string | undefined;
  imageId?: string | undefined;
  g?: number | undefined;
};

export function aadOf(gen: number, p: Parts): string {
  const tail =
    p.kind === 'chunk' ? [p.dev, p.seq] : p.kind === 'member' ? [p.memberId] : p.kind === 'blob' ? [p.imageId] : p.kind === 'wrap' ? [p.g] : [];
  return ['rl1', p.kind, gen, p.lib, ...tail].join('|');
}

export function seal(plain: Uint8Array, nonce: Uint8Array, gen: number, key: Uint8Array, p: Parts): Buffer {
  const head = Buffer.alloc(5);
  head[0] = 1;
  head.writeUInt32BE(gen, 1);
  const c = createCipheriv('aes-256-gcm', kAead(key), nonce);
  c.setAAD(Buffer.from(aadOf(gen, p)));
  return Buffer.concat([head, nonce, c.update(plain), c.final(), c.getAuthTag()]);
}

/** The generation in the header, or MALFORMED / UNSUPPORTED_VERSION. */
export function headerGen(sealed: Uint8Array): number {
  const b = Buffer.from(sealed.buffer, sealed.byteOffset, sealed.byteLength);
  if (b.length < MIN_SEALED) throw new WireError('MALFORMED');
  // 0x00 and 0xFF are never a version; 0x02-0xFE are versions we do not know
  if (b[0] === 0 || b[0] === 0xff) throw new WireError('MALFORMED');
  if (b[0] !== 1) throw new WireError('UNSUPPORTED_VERSION');
  const gen = b.readUInt32BE(1);
  if (gen >= 0x80000000) throw new WireError('MALFORMED');
  return gen;
}

export function open(sealed: Uint8Array, keys: ReadonlyMap<number, Uint8Array>, p: Parts): Buffer {
  const gen = headerGen(sealed);
  const b = Buffer.from(sealed.buffer, sealed.byteOffset, sealed.byteLength);
  const key = keys.get(gen);
  if (!key) throw new WireError('UNKNOWN_GEN');
  try {
    const d = createDecipheriv('aes-256-gcm', kAead(key), b.subarray(5, 5 + NONCE_LEN));
    d.setAAD(Buffer.from(aadOf(gen, p)));
    d.setAuthTag(b.subarray(b.length - TAG_LEN));
    const plain = Buffer.concat([d.update(b.subarray(5 + NONCE_LEN, b.length - TAG_LEN)), d.final()]);
    if (p.kind === 'blob' && createHash('sha256').update(plain).digest('hex') !== p.imageId) throw new WireError('CONTENT_MISMATCH');
    return plain;
  } catch (e) {
    if (e instanceof WireError) throw e;
    throw new WireError('AUTH_FAILED');
  }
}
