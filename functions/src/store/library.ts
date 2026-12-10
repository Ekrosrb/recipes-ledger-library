// Reading a library's membership state and applying the effects the rules decide on (spec §2.4, §4).
import {
  Timestamp,
  type DocumentReference,
  type DocumentSnapshot,
  type Firestore,
  type Query,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
  type Transaction,
} from 'firebase-admin/firestore';
import type { Role } from '../codes.ts';
import type { Deps } from '../deps.ts';
import type { Effect, LibState, State } from '../membership.ts';

export const path = {
  lib: (l: string) => `libraries/${l}`,
  members: (l: string) => `libraries/${l}/members`,
  member: (l: string, u: string) => `libraries/${l}/members/${u}`,
  invites: (l: string) => `libraries/${l}/invites`,
  invite: (l: string, i: string) => `libraries/${l}/invites/${i}`,
  devices: (l: string) => `libraries/${l}/devices`,
  keys: (l: string) => `libraries/${l}/keys`,
  key: (l: string, g: number) => `libraries/${l}/keys/${g}`,
  creator: (u: string) => `creators/${u}`,
  creatorCode: (hash: string) => `creatorCodes/${hash}`,
};

/** Reads either inside a transaction or straight from the database. */
export interface Reader {
  doc(ref: DocumentReference): Promise<DocumentSnapshot>;
  query(q: Query): Promise<QuerySnapshot>;
}

export const txReader = (tx: Transaction): Reader => ({
  doc: (ref) => tx.get(ref),
  query: (q) => tx.get(q),
});

export const dbReader: Reader = {
  doc: (ref) => ref.get(),
  query: (q) => q.get(),
};

export interface Loaded {
  head: DocumentSnapshot;
  lib: LibState;
  members: Record<string, Role>;
  memberDocs: QueryDocumentSnapshot[];
}

export function libStateOf(head: DocumentSnapshot): LibState {
  if (!head.exists) return { exists: false, deleting: null, createdBy: null, keyGen: 0 };
  const d = head.data()!;
  const by = (d['deleting'] as { by?: unknown } | undefined | null)?.by;
  return {
    exists: true,
    deleting: typeof by === 'string' ? { by } : d['deleting'] ? { by: '' } : null,
    createdBy: typeof d['createdBy'] === 'string' ? d['createdBy'] : null,
    keyGen: typeof d['keyGen'] === 'number' ? d['keyGen'] : 0,
  };
}

/** The head document plus the whole members collection (spec §2.4 A-A). */
export async function load(r: Reader, db: Firestore, lib: string): Promise<Loaded> {
  const head = await r.doc(db.doc(path.lib(lib)));
  const snap = await r.query(db.collection(path.members(lib)));
  const members: Record<string, Role> = {};
  for (const d of snap.docs) members[d.id] = d.get('role') as Role;
  return { head, lib: libStateOf(head), members, memberDocs: snap.docs };
}

export const stateOf = (l: Loaded, actor: string): State => ({ lib: l.lib, members: l.members, actor });

/** What goes with a member when they are erased: their devices and the invites they created. */
export interface Erasee {
  devices: QueryDocumentSnapshot[];
  invites: QueryDocumentSnapshot[];
}

export async function loadErasee(r: Reader, db: Firestore, lib: string, uid: string): Promise<Erasee> {
  const devices = await r.query(db.collection(path.devices(lib)).where('uid', '==', uid));
  const invites = await r.query(db.collection(path.invites(lib)).where('createdBy', '==', uid));
  return { devices: devices.docs, invites: invites.docs };
}

export interface ApplyInput {
  deps: Deps;
  tx: Transaction;
  lib: string;
  loaded: Loaded;
  effects: Effect[];
  erasee?: Erasee;
  inviteId?: string;
}

/**
 * Writes the effects of an allowed membership change and bumps the head. Call after all reads.
 * Returns the key generation after the change.
 */
export function applyMembership(a: ApplyInput): number {
  const { deps, tx, lib, loaded, effects } = a;
  const db = deps.db;
  const now = Timestamp.fromDate(deps.now());
  let keyGen = loaded.lib.keyGen;
  let membersChanged = false;
  for (const e of effects) {
    switch (e.type) {
      case 'addMember':
        tx.create(db.doc(path.member(lib, e.uid)), { uid: e.uid, role: e.role, name: null, joinedAt: now });
        membersChanged = true;
        break;
      case 'setRole':
        tx.update(db.doc(path.member(lib, e.uid)), { role: e.role });
        membersChanged = true;
        break;
      case 'erase':
        tx.delete(db.doc(path.member(lib, e.uid)));
        for (const d of a.erasee?.devices ?? []) if (d.get('erasedAt') === undefined) tx.update(d.ref, { erasedAt: now });
        for (const i of a.erasee?.invites ?? []) tx.delete(i.ref);
        membersChanged = true;
        break;
      case 'consumeInvite':
        if (a.inviteId) tx.delete(db.doc(path.invite(lib, a.inviteId)));
        break;
      case 'newKeyGen':
        deps.vault.createGen(tx, lib, e.gen);
        keyGen = e.gen;
        break;
      default:
        break;
    }
  }
  if (membersChanged) {
    const d = loaded.head.data()!;
    tx.update(loaded.head.ref, {
      v: (d['v'] as number) + 1,
      membersV: (d['membersV'] as number) + 1,
      ...(keyGen !== loaded.lib.keyGen ? { keyGen } : {}),
    });
  }
  return keyGen;
}

/** Step 1 of a library delete: mark the head, remove every member (revokes all clients at once). */
export function startDelete(deps: Deps, tx: Transaction, loaded: Loaded, by: string): void {
  const d = loaded.head.data()!;
  tx.update(loaded.head.ref, { deleting: { by, at: Timestamp.fromDate(deps.now()) }, v: (d['v'] as number) + 1 });
  for (const m of loaded.memberDocs) tx.delete(m.ref);
}
