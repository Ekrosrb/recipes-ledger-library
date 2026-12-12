// The uid of a signed-in person (D38 §3): the first 26 characters of base32(HMAC-SHA256(RL_UID_KEY, "rl-uid-v1|" + sub)).
// The key comes from the secret RL_UID_KEY (payload `uid1:...`), read once per instance and checked against config/server.
import { createHmac } from 'node:crypto';
import { ApiError, toApiError } from '../errors.ts';
import type { ServerConfig } from '../keys/config.ts';
import { base32, parseUidKey, uidKeyFp } from '../keys/secrets.ts';

export type UidKeyStatus = 'ok' | 'missing' | 'malformed' | 'mismatch' | 'unchecked';

export interface UidKey {
  /** Load the key and check it against config/server. Throws NOT_CONFIGURED (or UNAVAILABLE when Firestore fails). */
  ready(): Promise<void>;
  /** The uid of a Google `sub`. Call after ready(). */
  uidOf(sub: string): string;
  /** For the health check: never throws. */
  status(): Promise<UidKeyStatus>;
}

export interface UidKeyOptions {
  config: ServerConfig;
  /** The text of the secret RL_UID_KEY, read when first needed. */
  payload: () => string | undefined;
  /** Accept the published TEST key (emulator and tests only). */
  allowTestKeys: boolean;
  /** Failures: the reason only, never bytes. */
  log: (line: Record<string, unknown>) => void;
}

/** The published TEST key of vectors/keys/v1/secrets.json (bytes 0xa0..). Never a real key. */
const TEST_UID_KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => 0xa0 + i)).toString('hex');

export function uidFor(key: Uint8Array, sub: string): string {
  return base32(createHmac('sha256', key).update(`rl-uid-v1|${sub}`, 'utf8').digest()).toLowerCase().slice(0, 26);
}

type Loaded = { ok: true; key: Buffer } | { ok: false; status: 'missing' | 'malformed' };
type Guard = 'ok' | 'unchecked' | 'mismatch';

export class ConfiguredUidKey implements UidKey {
  readonly #o: UidKeyOptions;
  #loaded: Loaded | undefined;
  #guard: Guard | undefined;

  constructor(o: UidKeyOptions) {
    this.#o = o;
  }

  #load(): Loaded {
    if (this.#loaded) return this.#loaded;
    let text: string | undefined;
    try {
      text = this.#o.payload();
    } catch {
      text = undefined;
    }
    let r: Loaded = { ok: false, status: 'missing' };
    let reason = 'missing';
    if (text !== undefined && text.trim() !== '') {
      try {
        const key = parseUidKey(text);
        if (!this.#o.allowTestKeys && key.toString('hex') === TEST_UID_KEY) {
          r = { ok: false, status: 'malformed' };
          reason = 'testKey';
        } else {
          r = { ok: true, key };
        }
      } catch {
        r = { ok: false, status: 'malformed' };
        reason = 'malformed';
      }
    }
    if (!r.ok) this.#o.log({ event: 'uidKey', reason });
    this.#loaded = r;
    return r;
  }

  async #check(key: Buffer): Promise<Guard> {
    if (this.#guard) return this.#guard;
    const stored = (await this.#o.config.read()).uidKeyFp;
    const g: Guard = stored === undefined ? 'unchecked' : stored === uidKeyFp(key) ? 'ok' : 'mismatch';
    if (g === 'mismatch') this.#o.log({ event: 'uidKey', reason: 'mismatch' });
    this.#guard = g;
    return g;
  }

  async ready(): Promise<void> {
    const l = this.#load();
    if (!l.ok) throw new ApiError('NOT_CONFIGURED', undefined, 'key');
    let g: Guard;
    try {
      g = await this.#check(l.key);
    } catch (e) {
      throw toApiError(e);
    }
    if (g === 'mismatch') throw new ApiError('NOT_CONFIGURED', undefined, 'key');
  }

  uidOf(sub: string): string {
    const l = this.#load();
    if (!l.ok || this.#guard === undefined || this.#guard === 'mismatch') throw new ApiError('NOT_CONFIGURED', undefined, 'key');
    return uidFor(l.key, sub);
  }

  async status(): Promise<UidKeyStatus> {
    const l = this.#load();
    if (!l.ok) return l.status;
    try {
      return await this.#check(l.key);
    } catch {
      return 'unchecked';
    }
  }
}
