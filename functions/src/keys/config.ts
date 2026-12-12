// The document config/server, read once per instance. The KEK guard and the uid key guard share this one read.
import type { Firestore } from 'firebase-admin/firestore';

export interface ServerDoc {
  kekFp?: unknown;
  uidKeyFp?: unknown;
}

export interface ServerConfig {
  /** The fields the guards compare. A missing document gives an empty object. A failed read throws and is not remembered. */
  read(): Promise<ServerDoc>;
}

export class FirestoreConfig implements ServerConfig {
  readonly #db: Firestore;
  #doc: ServerDoc | undefined;
  #reading: Promise<ServerDoc> | undefined;

  constructor(db: Firestore) {
    this.#db = db;
  }

  read(): Promise<ServerDoc> {
    if (this.#doc) return Promise.resolve(this.#doc);
    this.#reading ??= (async () => {
      try {
        const snap = await this.#db.doc('config/server').get();
        const doc: ServerDoc = snap.exists ? { kekFp: snap.get('kekFp'), uidKeyFp: snap.get('uidKeyFp') } : {};
        this.#doc = doc;
        return doc;
      } finally {
        this.#reading = undefined;
      }
    })();
    return this.#reading;
  }
}
