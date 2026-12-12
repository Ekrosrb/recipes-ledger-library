// Shared fixtures for the function tests (spec §7): deps against the emulators, minted tokens, seed, call helper.
// Run these only under `firebase emulators:exec` (npm run test:functions).
import { deepStrictEqual } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, beforeEach } from 'node:test';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, doc, getDoc, getDocs, setDoc, updateDoc, writeBatch, type Firestore as ClientFirestore } from 'firebase/firestore';
import { Timestamp, type DocumentReference, type Firestore } from '../../../functions/testing/admin.ts';
import { codeHash } from '../../../functions/src/codes.ts';
import { realDeps, type Deps } from '../../../functions/src/deps.ts';
import { FirestoreConfig } from '../../../functions/src/keys/config.ts';
import { RPC, type ErrorCode } from '../../../functions/src/errors.ts';
import { parseKekRing } from '../../../functions/src/keys/secrets.ts';
import { KekVault } from '../../../functions/src/keys/vault.ts';
import { unwrapKey, wrapKey } from '../../../functions/src/keys/wrap.ts';
import { dispatch } from '../../../functions/src/ops.ts';
import { DEFAULT_ANDROID_CLIENT_IDS, DEFAULT_WEB_CLIENT_ID } from '../../../functions/src/session/clients.ts';
import { EmulatorGoogleVerifier, RsaGoogleVerifier } from '../../../functions/src/session/google.ts';
import { newLimits } from '../../../functions/src/session/limiter.ts';
import { ConfiguredUidKey } from '../../../functions/src/session/uid.ts';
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

// ---- deps ----

// The function process of the emulator accepts unsigned Google tokens on a demo project; so do these deps.
const noCerts = new RsaGoogleVerifier({ get: async () => { throw new Error('no certificates in tests'); } });
const base = realDeps({
  projectId: PROJECT,
  allowTestKeys: true,
  webClientId: () => DEFAULT_WEB_CLIENT_ID,
  androidClientIds: () => DEFAULT_ANDROID_CLIENT_IDS,
  google: new EmulatorGoogleVerifier(noCerts, { FUNCTIONS_EMULATOR: 'true' }, PROJECT),
});
export const db: Firestore = base.db;

export interface TestDeps extends Deps {
  logs: Array<Record<string, unknown>>;
}

// The published TEST secrets of vectors/keys/v1/secrets.json. The vault accepts them here because the tests say so.
const SECRETS = JSON.parse(readFileSync(join(ROOT, 'vectors', 'keys', 'v1', 'secrets.json'), 'utf8')) as {
  kekPayloadV1: string;
  kekPayloadRing: string;
  uidKeyFp: string;
  uidPayload: string;
  kekFp: Record<string, string>;
};
export const KEK_PAYLOAD = SECRETS.kekPayloadV1;
export const KEK_RING_PAYLOAD = SECRETS.kekPayloadRing;
export const UID_KEY_PAYLOAD = SECRETS.uidPayload;
export const TEST_FP = { uidKeyFp: SECRETS.uidKeyFp, kekFp: SECRETS.kekFp['1']! };
const RING = parseKekRing(KEK_PAYLOAD);

export function testVault(d: Deps, payload: string | undefined): KekVault {
  return new KekVault({
    db: d.db, now: () => d.now(), random: (n) => d.random(n), payload: () => payload, allowTestKeys: true, log: (l) => d.log(l),
  });
}

/** `kek`, `uidKey`: the text of RL_KEK and RL_UID_KEY for this call; undefined = the secret is missing. */
export function makeDeps(over: Partial<Deps> = {}, o: { kek?: string | undefined; uidKey?: string | undefined } = { kek: KEK_PAYLOAD }): TestDeps {
  const logs: Array<Record<string, unknown>> = [];
  const d: TestDeps = { ...base, limits: newLimits(), log: (line) => logs.push(line), logs, ...over };
  if (!over.vault) d.vault = testVault(d, o.kek);
  if (!over.uidKey) {
    d.config = new FirestoreConfig(d.db);
    d.uidKey = new ConfiguredUidKey({
      config: d.config, payload: () => ('uidKey' in o ? o.uidKey : UID_KEY_PAYLOAD), allowTestKeys: true, log: (l) => d.log(l),
    });
  }
  return d;
}

// ---- library keys and wraps (the crypto/v1 test keys, wrapped with the test KEK) ----

const CRYPTO_KEYS = JSON.parse(readFileSync(join(ROOT, 'vectors', 'crypto', 'v1', 'keys.json'), 'utf8')) as { keys: Array<{ gen: number; k: string }> };
/** gens 0 and 1 are the crypto/v1 keys, the others are made up but fixed */
export const libKey = (g: number): Buffer => {
  const known = CRYPTO_KEYS.keys.find((k) => k.gen === g);
  return known ? Buffer.from(known.k, 'hex') : Buffer.alloc(32, 0x40 + g);
};
export const wrapFor = (lib: string, g: number): Buffer => wrapKey(RING[0]!, libKey(g), lib, g, Buffer.alloc(12, g + 1));
export const keyData = (lib: string, g: number): Record<string, unknown> => ({ w: wrapFor(lib, g), kekVersion: 1, at: Timestamp.now() });
/** The key a stored keys/{g} document holds, opened with the test KEK. */
export const openStored = async (lib: string, g: number): Promise<Buffer> => {
  const d = (await db.doc(`libraries/${lib}/keys/${g}`).get()).data()!;
  return unwrapKey(RING, lib, g, d);
};

// ---- calling an op in-process ----

/**
 * What a test sees of a call. `status` is a shorthand for the old HTTP table, so assertions stay short:
 * 200 ok, 202 {more: true}, and the status of the error code. `rpc` is the HttpsError code, `body.error` is the details.
 */
export interface Res {
  status: number;
  body: unknown;
  rpc?: string;
}

const LEGACY: Record<ErrorCode, number> = {
  BAD_REQUEST: 400, UNAUTHENTICATED: 401, NOT_MEMBER: 403, NOT_ALLOWED: 403, MEMBER_GONE: 404, API_UNSUPPORTED: 404,
  LAST_ADMIN: 409, SOLE_ADMIN: 409, LIBRARY_EXISTS: 409, INVITE_INVALID: 410, CREATOR_CODE_INVALID: 410, BUSY: 429,
  INTERNAL: 500, UNAVAILABLE: 503, NOT_CONFIGURED: 503, KEY_UNAVAILABLE: 503, TOKEN_INVALID: 401, TOKEN_STALE: 401, WRONG_CLIENT: 412,
};
export { RPC };

export interface CallOpts {
  as?: string | null; // uid signed in with a custom token; null = not signed in
  provider?: string;
  deps?: Deps;
  /** send this as request.data instead of {op, ...data} */
  raw?: unknown;
}

export async function call(op: string, data: unknown, o: CallOpts = {}): Promise<Res> {
  const out = await dispatch(o.deps ?? makeDeps(), {
    data: 'raw' in o ? o.raw : { op, ...(data as object) },
    ...(o.as != null ? { auth: { uid: o.as, provider: o.provider ?? 'custom' } } : {}),
  });
  if (out.ok) return { status: (out.body as { more?: unknown } | null)?.more === true ? 202 : 200, body: out.body };
  return { status: LEGACY[out.error.code], rpc: out.error.rpc, body: { error: out.error.details() } };
}

export async function ok(op: string, body: unknown, as: string, deps?: Deps): Promise<unknown> {
  const r = await call(op, body, { as, ...(deps ? { deps } : {}) });
  if (r.status !== 200) throw new Error(`${op} -> ${r.status} ${JSON.stringify(r.body)}`);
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

  await put('config/server', { api: 1, apiMin: 1, version: 'v0.3.0', layoutV: 1, ...TEST_FP, updatedAt: now() });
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
  await put(P.key(0), keyData(L, 0));
  await put(P.key(1), keyData(L, 1));
  await put(P.lib(L2), {
    v: 1, devices: {}, w: null, keyGen: 0, membersV: 1, meta: null, fmt: 1, minApp: 20000, createdAt: now(), createdBy: UID.N,
  });
  await put(P.member(UID.N, L2), { uid: UID.N, role: 'admin', name: null, joinedAt: now() });
  await put(P.key(0, L2), keyData(L2, 0));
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
    firestore: { rules: readFileSync(join(ROOT, '..', 'firestore.rules'), 'utf8') },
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
import { seal } from '../../../functions/src/crypto/wire-v1.ts';
import { chunkData } from '../rules/seed.ts';

/** A chunk really sealed with the test key of generation `gen` (the rules only look at its size). */
export const sealedChunk = (lib: string, dev: string, seq: number, gen: number): Bytes =>
  Bytes.fromUint8Array(seal(Buffer.from(`chunk ${seq}`), Buffer.alloc(12, 9), gen, libKey(gen), { kind: 'chunk', lib, dev, seq }));

export const sealed = (n: number, fill = 7): Bytes => Bytes.fromUint8Array(new Uint8Array(n).fill(fill));

export async function headOf(lib = L): Promise<{ v: number; membersV: number; keyGen: number; devices: Record<string, number> }> {
  const d = (await data(P.lib(lib)))!;
  return { v: d['v'] as number, membersV: d['membersV'] as number, keyGen: d['keyGen'] as number, devices: d['devices'] as Record<string, number> };
}

/** One push commit: [device create] + chunk + head update, as a member would send it. Throws on denial. */
export async function pushTo(
  cdb: ClientFirestore, uid: string, lib: string, dev: string, seq: number, v: number, o: { gen?: number; ct?: Bytes } = {},
): Promise<void> {
  const b = writeBatch(cdb);
  const sid = String(seq).padStart(20, '0');
  if (seq === 1) b.set(doc(cdb, P.device(dev, lib)), { uid, createdAt: serverTimestamp() });
  b.set(doc(cdb, P.chunk(dev, sid, lib)), chunkData(dev, { gen: o.gen ?? 0, ...(o.ct ? { ct: o.ct } : {}), from: `${(0x0192a4c3e5f0 + seq).toString(16).padStart(12, '0')}.0000.${dev}`, to: `${(0x0192a4c3e5f0 + seq + 1).toString(16).padStart(12, '0')}.0000.${dev}` }));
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
  await db.doc(P.key(0, lib)).set(keyData(lib, 0));
}
