// Shared fixtures for the rules tests (spec §6): ids, actors, seed data and commit builders.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, beforeEach } from 'node:test';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { Bytes, doc, FieldPath, setLogLevel, serverTimestamp, setDoc, Timestamp, writeBatch, type Firestore } from 'firebase/firestore';

setLogLevel('silent');

export const ROOT = join(import.meta.dirname, '..', '..');
export const pad26 = (s: string): string => s.padEnd(26, 'a');
export const L = pad26('lib');
export const L2 = pad26('libtwo');
// replica ids may start with a digit: the field path ``devices.`2…` `` needs quoting (REST tests)
export const DEV = { e: pad26('2edev'), e2: pad26('3e2dev'), r: pad26('4rdev'), a: pad26('5adev'), n: pad26('6newdev'), n2: pad26('7newdev') };
export const BLOB = 'ab'.repeat(32);
export const INVITE = pad26('invite');

export const UID = { A: 'uid-admin', E: 'uid-editor', E2: 'uid-editor-2', V: 'uid-viewer', N: 'uid-nobody', R: 'uid-removed' } as const;
export type Who = 'U' | keyof typeof UID;

export const seq20 = (n: number): string => String(n).padStart(20, '0');
export const bytesN = (n: number, fill = 1): Bytes => Bytes.fromUint8Array(new Uint8Array(n).fill(fill));
export const hlc = (dev: string, ms: number, counter = 0): string =>
  `${(0x0192a4c3e5f0 + ms).toString(16).padStart(12, '0')}.${counter.toString(16).padStart(4, '0')}.${dev}`;

export const P = {
  lib: (l = L) => `libraries/${l}`,
  member: (u: string, l = L) => `libraries/${l}/members/${u}`,
  device: (d: string, l = L) => `libraries/${l}/devices/${d}`,
  chunk: (d: string, s: number | string, l = L) => `libraries/${l}/devices/${d}/chunks/${typeof s === 'number' ? seq20(s) : s}`,
  blob: (b = BLOB, l = L) => `libraries/${l}/blobs/${b}`,
  invite: (i = INVITE, l = L) => `libraries/${l}/invites/${i}`,
  key: (g: number, l = L) => `libraries/${l}/keys/${g}`,
};

export async function createEnv(): Promise<RulesTestEnvironment> {
  return initializeTestEnvironment({ projectId: 'demo-rl', firestore: { rules: readFileSync(join(ROOT, '..', 'firestore.rules'), 'utf8') } });
}

// Call at the top of a test file: one emulator environment, re-seeded before every test.
export async function harness(): Promise<{ env: RulesTestEnvironment; as: (w: Who) => Firestore }> {
  const env = await createEnv();
  beforeEach(() => reset(env));
  after(() => env.cleanup());
  return { env, as: (w) => dbOf(env, w) };
}

export const dbOf = (env: RulesTestEnvironment, who: Who): Firestore =>
  (who === 'U' ? env.unauthenticatedContext() : env.authenticatedContext(UID[who])).firestore() as unknown as Firestore;

function clean<T extends Record<string, unknown>>(o: T): T {
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
}

// A valid chunk document; an override with value undefined removes the field.
export const chunkData = (dev: string, over: Record<string, unknown> = {}): Record<string, unknown> =>
  clean({ ct: bytesN(100), gen: 1, from: hlc(dev, 1), to: hlc(dev, 6), n: 3, at: serverTimestamp(), ...over });

export const blobData = (over: Record<string, unknown> = {}): Record<string, unknown> =>
  clean({ ct: bytesN(100), gen: 1, at: serverTimestamp(), ...over });

export const inviteData = (over: Record<string, unknown> = {}): Record<string, unknown> =>
  clean({
    role: 'editor',
    secretHash: 'f'.repeat(64),
    expiresAt: Timestamp.fromMillis(Date.now() + 3_600_000),
    createdBy: UID.A,
    createdAt: serverTimestamp(),
    ...over,
  });

const head = (v: number, devices: Record<string, number>, keyGen: number, w: { d: string; s: string } | null) => ({
  v, devices, w, keyGen, membersV: 3, meta: bytesN(60), fmt: 1, minApp: 20000, createdAt: Timestamp.now(), createdBy: UID.A,
});

// Seed with rules disabled, as the function would write it.
export async function reset(env: RulesTestEnvironment): Promise<void> {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore() as unknown as Firestore;
    const put = (path: string, data: Record<string, unknown>) => setDoc(doc(db, path), data);
    const member = (uid: string, role: string) => put(P.member(uid), { uid, role, name: bytesN(40), joinedAt: Timestamp.now() });
    const device = (d: string, uid: string) => put(P.device(d), { uid, createdAt: Timestamp.now() });
    const stored = (dev: string, n: number) => ({ ct: bytesN(100), gen: n === 2 ? 1 : 0, from: hlc(dev, n), to: hlc(dev, n + 1), n: 1, at: Timestamp.now() });

    await put('config/server', { api: 1, apiMin: 1, version: 'v0.1.0', layoutV: 1, updatedAt: Timestamp.now() });
    await put(P.lib(), head(5, { [DEV.e]: 2, [DEV.e2]: 1, [DEV.r]: 1 }, 1, { d: DEV.e, s: seq20(2) }));
    await member(UID.A, 'admin');
    await member(UID.E, 'editor');
    await member(UID.E2, 'editor');
    await member(UID.V, 'viewer');
    await device(DEV.e, UID.E);
    await device(DEV.e2, UID.E2);
    await device(DEV.r, UID.R);
    await put(P.chunk(DEV.e, 1), stored(DEV.e, 1));
    await put(P.chunk(DEV.e, 2), stored(DEV.e, 2));
    await put(P.chunk(DEV.e2, 1), stored(DEV.e2, 1));
    await put(P.chunk(DEV.r, 1), stored(DEV.r, 1));
    await put(P.blob(), { ct: bytesN(100), gen: 0, at: Timestamp.now() });
    await put(P.invite(), { role: 'viewer', secretHash: 'e'.repeat(64), expiresAt: Timestamp.fromMillis(Date.now() + 3_600_000), createdBy: UID.A, createdAt: Timestamp.now() });
    await put(P.key(0), { w: bytesN(65), kekVersion: 1, at: Timestamp.now() });
    await put(P.key(1), { w: bytesN(65), kekVersion: 1, at: Timestamp.now() });
    await put(P.lib(L2), head(1, {}, 0, null));
    await put(P.member(UID.N, L2), { uid: UID.N, role: 'admin', name: null, joinedAt: Timestamp.now() });
  });
}

export type PushSpec = {
  dev: string;
  seq: number;
  sid?: string; // doc id of the chunk when it is not the padded seq
  v?: number; // head v written (default 6 = seed 5 + 1)
  devVal?: number; // head devices[dev] written (default seq)
  w?: { d: string; s: string };
  chunk?: Record<string, unknown> | null; // overrides; null = no chunk in the commit
  head?: boolean; // false = no head update in the commit
  device?: boolean; // device doc create (default: when seq is 1)
  deviceData?: Record<string, unknown>;
  headExtra?: Array<[string, unknown]>;
  devicesExtra?: Record<string, number>;
};

// One push commit: [device create] + chunk create + head update (the transport's push, spec §1.5).
export async function push(db: Firestore, uid: string, o: PushSpec): Promise<void> {
  const b = writeBatch(db);
  const upd = b.update.bind(b) as (...a: unknown[]) => void;
  const sid = o.sid ?? seq20(o.seq);
  if (o.device ?? o.seq === 1) {
    b.set(doc(db, P.device(o.dev)), clean({ uid, createdAt: serverTimestamp(), ...o.deviceData }));
  }
  if (o.chunk !== null) b.set(doc(db, P.chunk(o.dev, sid)), chunkData(o.dev, o.chunk));
  if (o.head !== false) {
    const kv: unknown[] = [
      'v', o.v ?? 6,
      new FieldPath('devices', o.dev), o.devVal ?? o.seq,
      'w', o.w ?? { d: o.dev, s: sid },
    ];
    for (const [k, n] of Object.entries(o.devicesExtra ?? {})) kv.push(new FieldPath('devices', k), n);
    for (const [k, x] of o.headExtra ?? []) kv.push(k, x);
    upd(doc(db, P.lib()), ...kv);
  }
  await b.commit();
}

// Self rename: member name change + membersV and v bump in one commit (spec M1).
export async function rename(
  db: Firestore,
  uid: string,
  o: { target?: string; name?: unknown; member?: boolean; head?: boolean; extra?: Record<string, unknown> } = {},
): Promise<void> {
  const b = writeBatch(db);
  if (o.member !== false) b.update(doc(db, P.member(o.target ?? uid)), { name: o.name ?? bytesN(40, 9), ...o.extra });
  if (o.head !== false) b.update(doc(db, P.lib()), { v: 6, membersV: 4 });
  await b.commit();
}
