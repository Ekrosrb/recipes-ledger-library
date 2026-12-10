// Shared fixtures for the function tests (spec §7): deps against the emulators, minted tokens, seed, call helper.
// Run these only under `firebase emulators:exec` (npm run test:functions).
import { deepStrictEqual } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, beforeEach } from 'node:test';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, doc, getDoc, getDocs, setDoc, updateDoc, writeBatch, type Firestore as ClientFirestore } from 'firebase/firestore';
import { Timestamp, type DocumentReference, type Firestore } from '../../functions/testing/admin.ts';
import { codeHash } from '../../functions/src/codes.ts';
import { realDeps, type Deps } from '../../functions/src/deps.ts';
import { handle, type Res } from '../../functions/src/http.ts';
import { PlaceholderVault } from '../../functions/src/keys/vault.ts';
import { bytesN, DEV, INVITE, L, L2, P, ROOT, UID, pad26 } from '../rules/seed.ts';

export { bytesN, DEV, INVITE, L, L2, P, UID, pad26 };

const AUTH_HOST = process.env['FIREBASE_AUTH_EMULATOR_HOST'];
const FS_HOST = process.env['FIRESTORE_EMULATOR_HOST'];
if (!AUTH_HOST || !FS_HOST) {
  // A machine with Google credentials must never reach a real project from a test.
  throw new Error('Run through `npm run test:functions`: the Auth and Firestore emulators are not set.');
}
export const PROJECT = 'demo-rl';

// More actors than the rules seed.
export const U = { ...UID, A2: 'uid-admin-2', C: 'uid-creator' } as const;
export const NEW_LIB = pad26('newlib');
export const NEW_LIB2 = pad26('newlib2');
export const NEW_LIB3 = pad26('newlib3');
export const SECRET = pad26('secret');
export const INVITE2 = pad26('invite2');
export const CODE = pad26('code');

// ---- tokens: the Admin SDK accepts unsigned ID tokens when it talks to the Auth emulator ----

const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');

export function token(
  uid: string,
  o: { provider?: string; project?: string; expiresIn?: number } = {},
): string {
  const project = o.project ?? PROJECT;
  const iat = Math.floor(Date.now() / 1000);
  return [
    b64({ alg: 'none', typ: 'JWT' }),
    b64({
      iss: `https://securetoken.google.com/${project}`,
      aud: project,
      auth_time: iat,
      user_id: uid,
      sub: uid,
      iat,
      exp: iat + (o.expiresIn ?? 3600),
      firebase: { identities: {}, sign_in_provider: o.provider ?? 'custom' },
    }),
    '',
  ].join('.');
}

// ---- deps ----

const base = realDeps({ projectId: PROJECT });
export const db: Firestore = base.db;

export interface TestDeps extends Deps {
  logs: Array<Record<string, unknown>>;
}

export function makeDeps(over: Partial<Deps> = {}): TestDeps {
  const logs: Array<Record<string, unknown>> = [];
  const d: TestDeps = {
    ...base,
    log: (line) => logs.push(line),
    logs,
    ...over,
  };
  if (!over.vault) d.vault = new PlaceholderVault(d.db, () => d.now(), true);
  return d;
}

export interface CallOpts {
  as?: string | null; // uid with a valid custom token; null = no header
  token?: string;
  method?: string;
  deps?: Deps;
  raw?: string;
}

export async function call(path: string, body: unknown, o: CallOpts = {}): Promise<Res> {
  const headers: Record<string, string> = {};
  const t = o.token ?? (o.as ? token(o.as) : undefined);
  if (t) headers['authorization'] = `Bearer ${t}`;
  return handle(o.deps ?? makeDeps(), {
    method: o.method ?? 'POST',
    path,
    headers,
    body: o.raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
}

export async function ok(path: string, body: unknown, as: string, deps?: Deps): Promise<unknown> {
  const r = await call(path, body, { as, ...(deps ? { deps } : {}) });
  if (r.status !== 200) throw new Error(`${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

export const errorOf = (r: Res): { code: string; libs?: string[] } => (r.body as { error: { code: string; libs?: string[] } }).error;

// ---- emulator housekeeping ----

export async function clearAll(): Promise<void> {
  const f = await fetch(`http://${FS_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  if (!f.ok) throw new Error(`clear firestore: ${f.status}`);
  const a = await fetch(`http://${AUTH_HOST}/emulator/v1/projects/${PROJECT}/accounts`, { method: 'DELETE' });
  if (!a.ok) throw new Error(`clear auth: ${a.status}`);
}

export async function createAuthUsers(uids: string[]): Promise<void> {
  const r = await fetch(`http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:batchCreate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer owner' },
    body: JSON.stringify({ users: uids.map((localId) => ({ localId })) }),
  });
  if (!r.ok) throw new Error(`create auth users: ${r.status} ${await r.text()}`);
}

export async function authUserExists(uid: string): Promise<boolean> {
  const r = await fetch(`http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:lookup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer owner' },
    body: JSON.stringify({ localId: [uid] }),
  });
  const j = (await r.json()) as { users?: unknown[] };
  return (j.users?.length ?? 0) > 0;
}

// ---- seed (Admin SDK, as the function would write it; same shape as the rules seed) ----

const now = (): Timestamp => Timestamp.now();
const hour = (): Timestamp => Timestamp.fromMillis(Date.now() + 3_600_000);

export interface SeedOpts {
  a2?: boolean; // second admin
  chunks?: number; // extra chunks per device
}

export async function seed(o: SeedOpts = {}): Promise<void> {
  // In emulator mode the Admin SDK looks the user up when it checks a token, so every actor needs an Auth user.
  await createAuthUsers(Object.values(U));
  const put = (p: string, data: Record<string, unknown>): Promise<unknown> => db.doc(p).set(data);
  const member = (uid: string, role: string, l = L): Promise<unknown> =>
    put(P.member(uid, l), { uid, role, name: Buffer.alloc(40, 1), joinedAt: now() });
  const device = (d: string, uid: string): Promise<unknown> => put(P.device(d), { uid, createdAt: now() });
  const chunk = (dev: string, n: number): Promise<unknown> =>
    put(P.chunk(dev, n), { ct: Buffer.alloc(100, 1), gen: 0, from: `h${n}`, to: `h${n + 1}`, n: 1, at: now() });

  await put('config/server', { api: 1, apiMin: 1, version: 'v0.2.0', layoutV: 1, updatedAt: now() });
  await put(P.lib(), {
    v: 5, devices: { [DEV.e]: 2, [DEV.e2]: 1, [DEV.r]: 1 }, w: { d: DEV.e, s: '00000000000000000002' }, keyGen: 1,
    membersV: 3, meta: Buffer.alloc(60, 1), fmt: 1, minApp: 20000, createdAt: now(), createdBy: UID.A,
  });
  await member(UID.A, 'admin');
  if (o.a2) await member(U.A2, 'admin');
  await member(UID.E, 'editor');
  await member(UID.E2, 'editor');
  await member(UID.V, 'viewer');
  await device(DEV.e, UID.E);
  await device(DEV.e2, UID.E2);
  await device(DEV.r, UID.R);
  await chunk(DEV.e, 1);
  await chunk(DEV.e, 2);
  await chunk(DEV.e2, 1);
  await chunk(DEV.r, 1);
  for (let i = 0; i < (o.chunks ?? 0); i++) await chunk(DEV.e2, 2 + i);
  await put(P.blob(), { ct: Buffer.alloc(100, 1), gen: 0, at: now() });
  await invite(INVITE, 'viewer', UID.A);
  await invite(pad26('einvite'), 'editor', UID.E);
  await put(P.key(0), { w: Buffer.alloc(65), kekVersion: 0, at: now() });
  await put(P.key(1), { w: Buffer.alloc(65), kekVersion: 0, at: now() });
  await put(P.lib(L2), {
    v: 1, devices: {}, w: null, keyGen: 0, membersV: 1, meta: null, fmt: 1, minApp: 20000, createdAt: now(), createdBy: UID.N,
  });
  await put(P.member(UID.N, L2), { uid: UID.N, role: 'admin', name: null, joinedAt: now() });
  await put(P.key(0, L2), { w: Buffer.alloc(65), kekVersion: 0, at: now() });
}

export async function invite(id: string, role: string, by: string, over: Record<string, unknown> = {}, lib = L): Promise<void> {
  await db.doc(P.invite(id, lib)).set({
    role, secretHash: sha(SECRET), expiresAt: hour(), createdBy: by, createdAt: now(), ...over,
  });
}

const sha = codeHash;

export async function setCreator(uid: string): Promise<void> {
  await db.doc(`creators/${uid}`).set({ addedAt: now() });
}

export async function setCreatorCode(code: string, expiresInMs = 7 * 86_400_000): Promise<void> {
  await db.doc(`creatorCodes/${codeHash(code)}`).set({ expiresAt: Timestamp.fromMillis(Date.now() + expiresInMs), createdAt: now() });
}

// ---- reading back ----

export const data = async (p: string): Promise<Record<string, unknown> | undefined> => (await db.doc(p).get()).data();
export const has = async (p: string): Promise<boolean> => (await db.doc(p).get()).exists;

/** Paths of every document under a library, subcollections included. */
export async function tree(lib = L): Promise<string[]> {
  const out: string[] = [];
  const walk = async (ref: DocumentReference): Promise<void> => {
    if ((await ref.get()).exists) out.push(ref.path);
    for (const c of await ref.listCollections()) for (const d of await c.listDocuments()) await walk(d);
  };
  await walk(db.doc(P.lib(lib)));
  return out.sort();
}

export const keyDocs = async (lib = L): Promise<string[]> =>
  (await db.collection(`libraries/${lib}/keys`).get()).docs.map((d) => d.id).sort();

export const members = async (lib = L): Promise<Record<string, string>> =>
  Object.fromEntries((await db.collection(`libraries/${lib}/members`).get()).docs.map((d) => [d.id, d.get('role') as string]));

export function plain(o: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!o) return o;
  const r: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) {
    r[k] = v instanceof Timestamp ? 'TS' : Buffer.isBuffer(v) ? `bytes${v.length}` : v && typeof v === 'object' ? plain(v as Record<string, unknown>) : v;
  }
  return r;
}

export function same(a: unknown, b: unknown, msg?: string): void {
  deepStrictEqual(a, b, msg);
}

// ---- hooks for test files ----

/** One call at the top of a file: re-seed before every test. */
export function reseed(o: SeedOpts = {}): void {
  beforeEach(async () => {
    await clearAll();
    await seed(o);
  });
}

// ---- client SDK (the rules) on the same emulator ----

let envPromise: Promise<RulesTestEnvironment> | undefined;
export function rulesEnv(): Promise<RulesTestEnvironment> {
  envPromise ??= initializeTestEnvironment({
    projectId: PROJECT,
    firestore: { rules: readFileSync(join(ROOT, 'firestore.rules'), 'utf8') },
  });
  after(async () => {
    const e = await envPromise;
    await e?.cleanup();
    envPromise = undefined;
  });
  return envPromise;
}

export async function clientDb(uid: string): Promise<ClientFirestore> {
  return (await rulesEnv()).authenticatedContext(uid).firestore() as unknown as ClientFirestore;
}

export async function allowed(p: Promise<unknown>): Promise<boolean> {
  try {
    await p;
    return true;
  } catch (e) {
    if ((e as { code?: string }).code === 'permission-denied') return false;
    throw e;
  }
}

export { collection, doc, getDoc, getDocs, setDoc, updateDoc, writeBatch };

// ---- client-side commits for the rules checks (same shape as the app's transport) ----

import { Bytes, FieldPath, serverTimestamp } from 'firebase/firestore';
import { chunkData } from '../rules/seed.ts';

export const sealed = (n: number, fill = 7): Bytes => Bytes.fromUint8Array(new Uint8Array(n).fill(fill));

export async function headOf(lib = L): Promise<{ v: number; membersV: number; keyGen: number; devices: Record<string, number> }> {
  const d = (await data(P.lib(lib)))!;
  return { v: d['v'] as number, membersV: d['membersV'] as number, keyGen: d['keyGen'] as number, devices: d['devices'] as Record<string, number> };
}

/** One push commit: [device create] + chunk + head update, as a member would send it. Throws on denial. */
export async function pushTo(cdb: ClientFirestore, uid: string, lib: string, dev: string, seq: number, v: number): Promise<void> {
  const b = writeBatch(cdb);
  const sid = String(seq).padStart(20, '0');
  if (seq === 1) b.set(doc(cdb, P.device(dev, lib)), { uid, createdAt: serverTimestamp() });
  b.set(doc(cdb, P.chunk(dev, sid, lib)), chunkData(dev, { gen: 0, from: `${(0x0192a4c3e5f0 + seq).toString(16).padStart(12, '0')}.0000.${dev}`, to: `${(0x0192a4c3e5f0 + seq + 1).toString(16).padStart(12, '0')}.0000.${dev}` }));
  (b.update as (...a: unknown[]) => void)(doc(cdb, P.lib(lib)), 'v', v, new FieldPath('devices', dev), seq, 'w', { d: dev, s: sid });
  await b.commit();
}

/** Self rename: the member's name and the head counters in one commit. */
export async function renameSelf(cdb: ClientFirestore, uid: string, lib: string, v: number, membersV: number): Promise<void> {
  const b = writeBatch(cdb);
  b.update(doc(cdb, P.member(uid, lib)), { name: sealed(40, 9) });
  b.update(doc(cdb, P.lib(lib)), { v, membersV });
  await b.commit();
}

/** A small extra library: members (uid -> role), head `v` 1, key 0. */
export async function makeLib(lib: string, who: Record<string, string>, over: Record<string, unknown> = {}): Promise<void> {
  await db.doc(P.lib(lib)).set({
    v: 1, devices: {}, w: null, keyGen: 0, membersV: 1, meta: null, fmt: 1, minApp: 20000, createdAt: now(), createdBy: Object.keys(who)[0], ...over,
  });
  for (const [uid, role] of Object.entries(who)) await db.doc(P.member(uid, lib)).set({ uid, role, name: null, joinedAt: now() });
  await db.doc(P.key(0, lib)).set({ w: Buffer.alloc(65), kekVersion: 0, at: now() });
}
