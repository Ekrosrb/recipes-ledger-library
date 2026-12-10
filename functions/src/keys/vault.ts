// The seam for key handling (spec §5). P1.4 only writes keys; P1.8 adds the real vault and the keys route.
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { Timestamp } from 'firebase-admin/firestore';
import { ApiError } from '../errors.ts';

export interface KeyVault {
  /** Load what is needed (the KEK) before a transaction. Throws ApiError KEY_UNAVAILABLE. */
  ready(): Promise<void>;
  /** Inside a membership transaction, after all reads: write keys/{gen}. Writes only; runs again if the transaction retries. */
  createGen(tx: Transaction, lib: string, gen: number): void;
}

// Writes a key document with 65 zero bytes. It refuses to load outside the emulators, so a build without the
// real vault can never hand out a fake key.
export class PlaceholderVault implements KeyVault {
  readonly #db: Firestore;
  readonly #now: () => Date;
  readonly #allowed: boolean;

  constructor(db: Firestore, now: () => Date, allowed: boolean = process.env.FUNCTIONS_EMULATOR === 'true') {
    this.#db = db;
    this.#now = now;
    this.#allowed = allowed;
  }

  ready(): Promise<void> {
    return this.#allowed ? Promise.resolve() : Promise.reject(new ApiError('KEY_UNAVAILABLE'));
  }

  createGen(tx: Transaction, lib: string, gen: number): void {
    tx.create(this.#db.doc(`libraries/${lib}/keys/${gen}`), {
      w: Buffer.alloc(65),
      kekVersion: 0,
      at: Timestamp.fromDate(this.#now()),
    });
  }
}
