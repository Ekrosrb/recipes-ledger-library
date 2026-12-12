// Everything the routes need from the outside, in one object, so tests can build their own.
import { randomBytes } from 'node:crypto';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { ApiError } from './errors.ts';
import { FirestoreConfig, type ServerConfig } from './keys/config.ts';
import { KekVault, type KeyVault } from './keys/vault.ts';
import { parseClients, type Clients } from './session/clients.ts';
import { createVerifier, GoogleCerts, type GoogleVerifier } from './session/google.ts';
import { newLimits, type Limits } from './session/limiter.ts';
import { ConfiguredUidKey, type UidKey } from './session/uid.ts';

export interface AuthPort {
  /** Delete the Auth user. A user that is already gone is fine. */
  deleteUser(uid: string): Promise<void>;
}

export interface Signer {
  /** A Firebase custom token for the uid, with no extra claims. Throws ApiError NOT_CONFIGURED or UNAVAILABLE. */
  customToken(uid: string): Promise<string>;
}

export interface Deps {
  db: Firestore;
  auth: AuthPort;
  vault: KeyVault;
  /** config/server, read once; shared by the guards of the vault and of the uid key. */
  config: ServerConfig;
  uidKey: UidKey;
  signer: Signer;
  google: GoogleVerifier;
  /** The accepted Google clients, or undefined when the parameters are missing or malformed. */
  clients(): Clients | undefined;
  /** The project this function runs in. The sign-in nonce is bound to it. */
  projectId: string;
  limits: Limits;
  now(): Date;
  random(n: number): Uint8Array;
  log(line: Record<string, unknown>): void;
  /** Time one request may spend deleting before it answers {more: true}. */
  budgetMs: number;
  /** Documents per delete page. */
  pageSize: number;
  /** Named points where tests inject faults. Does nothing in production. */
  hook(name: string): void | Promise<void>;
}

export const DEFAULT_BUDGET_MS = 40_000;
export const DEFAULT_PAGE_SIZE = 400;

export interface RealDepsOptions extends Partial<Deps> {
  /** Default: the environment variable GCLOUD_PROJECT. */
  projectId?: string;
  /** The text of the secret RL_KEK. Default: the environment variable of that name (what a bound secret becomes). */
  kek?: () => string | undefined;
  /** The text of the secret RL_UID_KEY. Default: the environment variable of that name. */
  uidKeyText?: () => string | undefined;
  /** The parameters WEB_CLIENT_ID and ANDROID_CLIENT_IDS. Default: the environment variables of those names. */
  webClientId?: () => string | undefined;
  androidClientIds?: () => string | undefined;
  /** Accept the published TEST keys. Default: only inside the Functions emulator. */
  allowTestKeys?: boolean;
}

// Admin SDK error codes seen when the function may not sign, and when the network is the problem.
const signRefused = /permission|credential|iam/i;
const signNetwork = /network|unavailable|timeout|ECONN|ENOTFOUND/i;

export function realDeps(over: RealDepsOptions = {}): Deps {
  const { projectId: given, kek, uidKeyText, webClientId, androidClientIds, allowTestKeys, ...rest } = over;
  const projectId = given ?? process.env['GCLOUD_PROJECT'] ?? '';
  const app = getApps()[0] ?? initializeApp(projectId ? { projectId } : undefined);
  const db = getFirestore(app);
  const auth = getAuth(app);
  const now = rest.now ?? ((): Date => new Date());
  const config = new FirestoreConfig(db);
  const testKeys = allowTestKeys ?? process.env['FUNCTIONS_EMULATOR'] === 'true';
  const deps: Deps = {
    db,
    auth: {
      async deleteUser(uid) {
        try {
          await auth.deleteUser(uid);
        } catch (e) {
          if ((e as { code?: unknown }).code !== 'auth/user-not-found') throw e;
        }
      },
    },
    // The vault reads now, random and log from deps, so a test that replaces them is heard by the vault too.
    vault: new KekVault({
      db,
      config,
      now: () => deps.now(),
      random: (n) => deps.random(n),
      payload: kek ?? (() => process.env['RL_KEK']),
      allowTestKeys: testKeys,
      log: (line) => deps.log(line),
    }),
    config,
    uidKey: new ConfiguredUidKey({
      config,
      payload: uidKeyText ?? (() => process.env['RL_UID_KEY']),
      allowTestKeys: testKeys,
      log: (line) => deps.log(line),
    }),
    signer: {
      async customToken(uid) {
        try {
          return await auth.createCustomToken(uid);
        } catch (e) {
          const code = String((e as { code?: unknown }).code ?? '');
          if (signRefused.test(code)) throw new ApiError('NOT_CONFIGURED', undefined, 'sign');
          if (signNetwork.test(code)) throw new ApiError('UNAVAILABLE', undefined, 'sign');
          throw new ApiError('INTERNAL', undefined, 'sign');
        }
      },
    },
    google: createVerifier(new GoogleCerts(), process.env, projectId),
    clients: () => parseClients((webClientId ?? (() => process.env['WEB_CLIENT_ID']))(), (androidClientIds ?? (() => process.env['ANDROID_CLIENT_IDS']))()),
    projectId,
    limits: newLimits(),
    now,
    random: (n) => randomBytes(n),
    log: (line) => console.log(JSON.stringify(line)),
    budgetMs: DEFAULT_BUDGET_MS,
    pageSize: DEFAULT_PAGE_SIZE,
    hook: () => {},
    ...rest,
  };
  return deps;
}
