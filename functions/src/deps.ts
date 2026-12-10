// Everything the routes need from the outside, in one object, so tests can build their own.
import { randomBytes } from 'node:crypto';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { PlaceholderVault, type KeyVault } from './keys/vault.ts';

export interface AuthPort {
  /** Check an ID token (signature, project, expiry) and say who it is and how they signed in. Throws if invalid. */
  verify(token: string): Promise<{ uid: string; provider: string }>;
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
  /** Time one request may spend deleting before it answers 202. */
  budgetMs: number;
  /** Documents per delete page. */
  pageSize: number;
  /** Named points where tests inject faults. Does nothing in production. */
  hook(name: string): void | Promise<void>;
}

export const DEFAULT_BUDGET_MS = 40_000;
export const DEFAULT_PAGE_SIZE = 400;

export function realDeps(over: Partial<Deps> & { projectId?: string } = {}): Deps {
  const { projectId, ...rest } = over;
  const app = getApps()[0] ?? initializeApp(projectId ? { projectId } : undefined);
  const db = getFirestore(app);
  const auth = getAuth(app);
  const now = rest.now ?? ((): Date => new Date());
  return {
    db,
    auth: {
      async verify(token) {
        const d = await auth.verifyIdToken(token);
        return { uid: d.uid, provider: d.firebase.sign_in_provider };
      },
      async deleteUser(uid) {
        try {
          await auth.deleteUser(uid);
        } catch (e) {
          if ((e as { code?: unknown }).code !== 'auth/user-not-found') throw e;
        }
      },
    },
    vault: new PlaceholderVault(db, now),
    now,
    random: (n) => randomBytes(n),
    log: (line) => console.log(JSON.stringify(line)),
    budgetMs: DEFAULT_BUDGET_MS,
    pageSize: DEFAULT_PAGE_SIZE,
    hook: () => {},
    ...rest,
  };
}
