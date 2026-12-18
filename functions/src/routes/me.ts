// Ops meDelete (leave one library, or erase the caller from every library of the project; spec §4.5) and mine (the caller's libraries).
import { ApiError } from '../errors.ts';
import { isRole } from '../codes.ts';
import { decide } from '../membership.ts';
import type { Deps } from '../deps.ts';
import { dropAccountIfAlone } from '../store/account.ts';
import { runDeleter } from '../store/deleter.ts';
import {
  applyMembership,
  dbReader,
  load,
  loadErasee,
  path,
  startDelete,
  stateOf,
  txReader,
} from '../store/library.ts';
import { id26, type Handler } from './types.ts';

interface Outcome {
  lib: string;
  result: 'left' | 'deleted' | 'notMember';
  keyGen?: number;
  /** false while a library delete is still running */
  done: boolean;
}

/** One library, in its own transaction. Throws SOLE_ADMIN with the library in `libs`. */
async function leaveOne(deps: Deps, uid: string, lib: string, deadline: number): Promise<Outcome> {
  const db = deps.db;
  await deps.vault.warm();

  const step = await db.runTransaction(async (tx) => {
    const r = txReader(tx);
    const loaded = await load(r, db, lib);
    const erasee = loaded.members[uid] ? await loadErasee(r, db, lib, uid) : undefined;
    const d = decide(stateOf(loaded, uid), { type: 'leave' });
    if ('deny' in d) throw new ApiError('SOLE_ADMIN', [lib]);
    const first = d.allow[0];
    if (!first) return { kind: 'notMember' as const };
    if (first.type === 'continueDelete') return { kind: 'delete' as const };
    if (first.type === 'deleteLibrary') {
      startDelete(deps, tx, loaded, uid);
      return { kind: 'delete' as const };
    }
    const keyGen = applyMembership({ deps, tx, lib, loaded, effects: d.allow, ...(erasee ? { erasee } : {}) });
    return { kind: 'left' as const, keyGen };
  });

  if (step.kind === 'notMember') return { lib, result: 'notMember', done: true };
  if (step.kind === 'left') return { lib, result: 'left', keyGen: step.keyGen, done: true };
  const done = await runDeleter(deps, lib, deadline);
  return { lib, result: 'deleted', done };
}

/** Libraries this caller is in, plus deletes this caller started and did not finish. */
async function librariesOf(deps: Deps, uid: string): Promise<string[]> {
  const db = deps.db;
  const ids = new Set<string>();
  const inMembers = await db.collectionGroup('members').where('uid', '==', uid).get();
  for (const d of inMembers.docs) {
    const lib = d.ref.parent.parent;
    if (lib && lib.parent.id === 'libraries') ids.add(lib.id);
  }
  const deleting = await db.collection('libraries').where('deleting.by', '==', uid).get();
  for (const d of deleting.docs) ids.add(d.id);
  return [...ids].sort();
}

export const meDelete: Handler = async ({ deps, uid, body, deadline }) => {
  if (body['all'] !== undefined) {
    if (body['all'] !== true || body['lib'] !== undefined) throw new ApiError('BAD_REQUEST');
    return deleteAll(deps, uid, deadline);
  }
  const lib = id26(body, 'lib');
  const o = await leaveOne(deps, uid, lib, deadline);
  if (!o.done) return { body: { more: true } };
  const account = o.result === 'notMember' ? undefined : await dropAccountIfAlone(deps, uid);
  const row = {
    lib: o.lib,
    result: o.result,
    ...(o.keyGen !== undefined ? { keyGen: o.keyGen } : {}),
    ...(account ? { account } : {}),
  };
  return { body: { libs: [row] } };
};

async function deleteAll(deps: Deps, uid: string, deadline: number): Promise<{ body: unknown }> {
  const db = deps.db;
  const libs = await librariesOf(deps, uid);

  // Look first without writing: one sole-admin library stops the whole call.
  const blocked: string[] = [];
  for (const lib of libs) {
    const loaded = await load(dbReader, db, lib);
    if ('deny' in decide(stateOf(loaded, uid), { type: 'leave' })) blocked.push(lib);
  }
  if (blocked.length > 0) throw new ApiError('SOLE_ADMIN', blocked);

  const rows: Array<{ lib: string; result: Outcome['result']; keyGen?: number }> = [];
  const racing: string[] = [];
  let unfinished = false;
  for (const lib of libs) {
    try {
      const o = await leaveOne(deps, uid, lib, deadline);
      if (!o.done) unfinished = true;
      else rows.push({ lib, result: o.result, ...(o.keyGen !== undefined ? { keyGen: o.keyGen } : {}) });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'SOLE_ADMIN') racing.push(lib);
      else throw e;
    }
  }
  if (racing.length > 0) throw new ApiError('SOLE_ADMIN', racing);
  if (unfinished) return { body: { more: true } };

  await db.doc(path.creator(uid)).delete();
  await deps.auth.deleteUser(uid);
  return { body: { libs: rows, account: 'deleted' } };
}

/** The libraries the caller is a member of, sorted by id: `{libs: [{lib, role}]}`. No names, no keys, nobody else. */
export const mine: Handler = async ({ deps, uid }) => {
  const db = deps.db;
  const found = await db.collectionGroup('members').where('uid', '==', uid).get();
  const rows: Array<{ lib: string; role: string; head: ReturnType<typeof db.doc> }> = [];
  for (const d of found.docs) {
    const head = d.ref.parent.parent;
    const role = d.get('role');
    if (head && head.parent.id === 'libraries' && isRole(role)) rows.push({ lib: head.id, role, head });
  }
  const heads = rows.length > 0 ? await db.getAll(...rows.map((r) => r.head)) : [];
  const libs = rows
    .filter((_, i) => heads[i]?.exists && !heads[i].get('deleting'))
    .map(({ lib, role }) => ({ lib, role }))
    .sort((a, b) => (a.lib < b.lib ? -1 : a.lib > b.lib ? 1 : 0));
  return { body: { libs } };
};
