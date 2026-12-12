// The key vault (D35 §5, §7, §8): wraps new library keys with the KEK and opens stored ones.
// The KEK comes from the secret RL_KEK (payload `kek1:...`, see secrets.ts), read once per instance.
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { Timestamp } from 'firebase-admin/firestore';
import { ApiError, toApiError } from '../errors.ts';
import { FirestoreConfig, type ServerConfig } from './config.ts';
import { kekFp, parseKekRing, type KekEntry } from './secrets.ts';
import { unwrapKey, UnwrapError, wrapKey } from './wrap.ts';

export type KekStatus = 'ok' | 'missing' | 'malformed' | 'mismatch' | 'unchecked';

export interface KeyVault {
  /** Load the KEK and check it against config/server. Throws ApiError KEY_UNAVAILABLE (or UNAVAILABLE when Firestore fails). */
  ready(): Promise<void>;
  /** Like ready(), but never throws: call before a write transaction. createGen still refuses when the KEK is not usable. */
  warm(): Promise<void>;
  /** Inside a membership transaction, after all reads and after warm(): write keys/{gen}. Writes only; runs again if the transaction retries. */
  createGen(tx: Transaction, lib: string, gen: number): void;
  /** The 32 byte library key of a keys/{gen} document, or ApiError KEY_UNAVAILABLE. Call after ready(). */
  open(lib: string, gen: number, doc: { w?: unknown; kekVersion?: unknown }): Buffer;
  /** For the health check: never throws. */
  status(): Promise<{ kek: KekStatus; fp?: string }>;
}

export interface KekVaultOptions {
  db: Firestore;
  /** The reader of config/server. Default: its own, so a vault alone reads it once. Share one to read it once for all guards. */
  config?: ServerConfig;
  now: () => Date;
  random: (n: number) => Uint8Array;
  /** The text of the secret RL_KEK, read when first needed. */
  payload: () => string | undefined;
  /** Accept the published TEST keys (emulator and tests only). */
  allowTestKeys: boolean;
  /** Failures: gen and reason only, never bytes. */
  log: (line: Record<string, unknown>) => void;
}

// The published TEST KEKs of vectors/keys/v1/secrets.json (bytes 0x80.. and 0xc0..). Never a real key.
const testKek = (first: number): string => Buffer.from(Array.from({ length: 32 }, (_, i) => first + i)).toString('hex');
const TEST_KEKS = new Set([testKek(0x80), testKek(0xc0)]);

type Loaded = { ok: true; ring: KekEntry[] } | { ok: false; status: 'missing' | 'malformed' };
type Guard = 'ok' | 'unchecked' | 'mismatch';

export class KekVault implements KeyVault {
  readonly #o: KekVaultOptions;
  readonly #config: ServerConfig;
  #loaded: Loaded | undefined;
  #guard: Guard | undefined;
  #guarding: Promise<Guard> | undefined;

  constructor(o: KekVaultOptions) {
    this.#o = o;
    this.#config = o.config ?? new FirestoreConfig(o.db);
  }

  #load(): Loaded {
    if (this.#loaded) return this.#loaded;
    let text: string | undefined;
    try {
      text = this.#o.payload();
    } catch {
      text = undefined;
    }
    let r: Loaded;
    if (text === undefined || text.trim() === '') {
      r = { ok: false, status: 'missing' };
    } else {
      try {
        const ring = parseKekRing(text);
        if (!this.#o.allowTestKeys && ring.some((e) => TEST_KEKS.has(e.key.toString('hex')))) {
          this.#o.log({ event: 'kek', reason: 'testKey' });
          this.#loaded = r = { ok: false, status: 'malformed' };
          return r;
        } else {
          r = { ok: true, ring };
        }
      } catch {
        r = { ok: false, status: 'malformed' };
      }
    }
    if (!r.ok && r.status !== 'missing') this.#o.log({ event: 'kek', reason: r.status });
    if (!r.ok && r.status === 'missing') this.#o.log({ event: 'kek', reason: 'missing' });
    this.#loaded = r;
    return r;
  }

  /** One read of config/server per instance. A failed read is not remembered. */
  #check(ring: KekEntry[]): Promise<Guard> {
    if (this.#guard) return Promise.resolve(this.#guard);
    this.#guarding ??= (async () => {
      try {
        const stored = (await this.#config.read()).kekFp;
        const g: Guard = stored === undefined ? 'unchecked' : stored === kekFp(ring[0]!) ? 'ok' : 'mismatch';
        if (g === 'mismatch') this.#o.log({ event: 'kek', reason: 'mismatch' });
        this.#guard = g;
        return g;
      } finally {
        this.#guarding = undefined;
      }
    })();
    return this.#guarding;
  }

  async ready(): Promise<void> {
    const l = this.#load();
    if (!l.ok) throw new ApiError('KEY_UNAVAILABLE');
    let g: Guard;
    try {
      g = await this.#check(l.ring);
    } catch (e) {
      throw toApiError(e);
    }
    if (g === 'mismatch') throw new ApiError('KEY_UNAVAILABLE');
  }

  async warm(): Promise<void> {
    try {
      await this.ready();
    } catch {
      // createGen and open decide whether the KEK is needed
    }
  }

  /** The ring, once loaded and checked. */
  #usable(): KekEntry[] {
    const l = this.#load();
    if (!l.ok) throw new ApiError('KEY_UNAVAILABLE');
    if (this.#guard === undefined) throw new ApiError('UNAVAILABLE');
    if (this.#guard === 'mismatch') throw new ApiError('KEY_UNAVAILABLE');
    return l.ring;
  }

  createGen(tx: Transaction, lib: string, gen: number): void {
    const ring = this.#usable();
    const kek = ring[0]!;
    const key = this.#o.random(32);
    const nonce = this.#o.random(12);
    try {
      if (key.length !== 32 || nonce.length !== 12) throw new ApiError('INTERNAL');
      const w = wrapKey(kek, key, lib, gen, nonce);
      tx.create(this.#o.db.doc(`libraries/${lib}/keys/${gen}`), {
        w,
        kekVersion: kek.version,
        at: Timestamp.fromDate(this.#o.now()),
      });
    } finally {
      key.fill(0);
    }
  }

  open(lib: string, gen: number, doc: { w?: unknown; kekVersion?: unknown }): Buffer {
    const ring = this.#usable();
    try {
      return unwrapKey(ring, lib, gen, doc);
    } catch (e) {
      if (!(e instanceof UnwrapError)) throw e;
      this.#o.log({ event: 'unwrap', gen, reason: e.reason });
      throw new ApiError('KEY_UNAVAILABLE');
    }
  }

  async status(): Promise<{ kek: KekStatus; fp?: string }> {
    const l = this.#load();
    if (!l.ok) return { kek: l.status };
    const fp = kekFp(l.ring[0]!);
    try {
      const g = await this.#check(l.ring);
      return { kek: g, fp };
    } catch {
      return { kek: 'unchecked', fp };
    }
  }
}
