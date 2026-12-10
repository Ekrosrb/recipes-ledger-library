// Everything the routes need from the outside, in one object, so tests can build their own.
import { randomBytes } from 'node:crypto';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { KekVault, type KeyVault } from './keys/vault.ts';

export interface AuthPort {
  /** Delete the Auth user. A user that is already gone is fine. */
  deleteUser(uid: string): Promise<void>;
}

export interface Deps {
  db: Firestore;
  auth: AuthPort;
  vault: KeyVault;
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
  projectId?: string;
  /** The text of the secret RL_KEK. Default: the environment variable of that name (what a bound secret becomes). */
  kek?: () => string | undefined;
  /** Accept the published TEST keys. Default: only inside the Functions emulator. */
  allowTestKeys?: boolean;
}

export function realDeps(over: RealDepsOptions = {}): Deps {
  const { projectId, kek, allowTestKeys, ...rest } = over;
  const app = getApps()[0] ?? initializeApp(projectId ? { projectId } : undefined);
  const db = getFirestore(app);
  const auth = getAuth(app);
  const now = rest.now ?? ((): Date => new Date());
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
      now: () => deps.now(),
      random: (n) => deps.random(n),
      payload: kek ?? (() => process.env['RL_KEK']),
      allowTestKeys: allowTestKeys ?? process.env['FUNCTIONS_EMULATOR'] === 'true',
      log: (line) => deps.log(line),
    }),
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
