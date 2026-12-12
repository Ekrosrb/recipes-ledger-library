// Op health (D38 §4): what an admin or the app needs to know before sign-in. No sign-in needed.
// The answer holds no secret, fingerprint or uid. One answer per instance is kept: ten minutes when every check is ok,
// 30 seconds otherwise (a permission that arrives late shows up soon), and a probe that fails is not kept.
import { readFileSync } from 'node:fs';
import type { Deps } from '../deps.ts';
import { ApiError } from '../errors.ts';
import type { Handler } from '../routes/types.ts';

const KEEP_OK_MS = 10 * 60_000;
const KEEP_BAD_MS = 30_000;
const API = JSON.parse(readFileSync(new URL('../../api.json', import.meta.url), 'utf8')) as { min: number; max: number; version: string };

type Check = 'ok' | 'missing' | 'malformed' | 'mismatch' | 'unchecked';

interface Health {
  service: string;
  version: string;
  api: { min: number; max: number };
  clients: { web: string; android: string[] };
  checks: { firestore: 'ok' | 'fail'; uidKey: Check; kek: Check; signing: 'ok' | 'fail'; clients: 'ok' | 'bad' };
  at: string;
}

interface Kept {
  at: number;
  /** how long the answer stays; until the probe ends, it is shared by everyone who asks */
  ms: number;
  answer: Promise<Health>;
}

const kept = new WeakMap<Deps, Kept>();

async function probe(deps: Deps, nowMs: number): Promise<Health> {
  const clients = deps.clients();
  const firestore = await deps.config.read().then(
    () => 'ok' as const,
    () => 'fail' as const,
  );
  const uidKey = await deps.uidKey.status();
  const { kek } = await deps.vault.status();
  const signing = await deps.signer.customToken('rl-health-probe').then(
    () => 'ok' as const,
    () => 'fail' as const,
  );
  return {
    service: 'recipes-ledger-library',
    version: API.version,
    api: { min: API.min, max: API.max },
    clients: clients ?? { web: '', android: [] },
    checks: { firestore, uidKey, kek, signing, clients: clients ? 'ok' : 'bad' },
    at: new Date(nowMs).toISOString(),
  };
}

export const health: Handler = async ({ deps }) => {
  const nowMs = deps.now().getTime();
  if (!deps.limits.calls.take(nowMs)) throw new ApiError('BUSY', undefined, 'rate');
  let k = kept.get(deps);
  if (!k || nowMs - k.at >= k.ms) {
    const entry: Kept = { at: nowMs, ms: Infinity, answer: probe(deps, nowMs) };
    entry.answer.then(
      (h) => {
        entry.ms = Object.values(h.checks).every((v) => v === 'ok') ? KEEP_OK_MS : KEEP_BAD_MS;
      },
      () => {
        if (kept.get(deps) === entry) kept.delete(deps);
      },
    );
    kept.set(deps, entry);
    k = entry;
  }
  return { body: await k.answer };
};
