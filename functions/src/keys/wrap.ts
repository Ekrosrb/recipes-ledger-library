// Wrapping a library key with the KEK, and opening it again (D35 §4). Wire v1, kind `wrap`:
// header gen = kekVersion, AAD `rl1|wrap|<kekVersion>|<lib>|<g>`. No project id in the AAD.
import { headerGen, open, seal, WireError } from '../crypto/wire-v1.ts';
import type { KekEntry } from './secrets.ts';

export const WRAP_LEN = 65;

export type UnwrapReason = 'missing' | 'malformed' | 'mismatch' | 'unknownKek' | 'auth';

export class UnwrapError extends Error {
  readonly reason: UnwrapReason;
  constructor(reason: UnwrapReason) {
    super(reason);
    this.reason = reason;
  }
}

export const wrapKey = (kek: KekEntry, key: Uint8Array, lib: string, g: number, nonce: Uint8Array): Buffer =>
  seal(key, nonce, kek.version, kek.key, { kind: 'wrap', lib, g });

/** Checks in this order: present, 65 bytes, header, header gen = the document's kekVersion, KEK in the ring, tag. */
export function unwrapKey(ring: readonly KekEntry[], lib: string, g: number, doc: { w?: unknown; kekVersion?: unknown }): Buffer {
  const w = doc.w;
  if (w === undefined || w === null) throw new UnwrapError('missing');
  if (!(w instanceof Uint8Array) || w.length !== WRAP_LEN) throw new UnwrapError('malformed');
  let gen: number;
  try {
    gen = headerGen(w);
  } catch {
    throw new UnwrapError('malformed');
  }
  if (gen !== doc.kekVersion) throw new UnwrapError('mismatch');
  const kek = ring.find((e) => e.version === gen);
  if (!kek) throw new UnwrapError('unknownKek');
  let key: Buffer;
  try {
    key = open(w, new Map([[gen, kek.key]]), { kind: 'wrap', lib, g });
  } catch (e) {
    throw new UnwrapError(e instanceof WireError && e.code === 'AUTH_FAILED' ? 'auth' : 'malformed');
  }
  if (key.length !== 32) {
    key.fill(0);
    throw new UnwrapError('malformed');
  }
  return key;
}
