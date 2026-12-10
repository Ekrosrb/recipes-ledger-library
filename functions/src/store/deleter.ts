// Deletes a library that is marked `deleting`, in pages, inside a time budget (spec §4.6, D-A).
// Order: members and the marker (step 1, done by the route) -> invites -> blobs -> devices with their chunks ->
// keys -> head. Every page is safe to repeat.
import type { Query } from 'firebase-admin/firestore';
import type { Deps } from '../deps.ts';
import { path } from './library.ts';

const past = (deps: Deps, deadline: number): boolean => deps.now().getTime() >= deadline;

/** Delete a collection page by page. Returns false when the deadline passed before it was empty. */
async function drain(deps: Deps, q: Query, deadline: number): Promise<boolean> {
  for (;;) {
    const snap = await q.select().limit(deps.pageSize).get();
    if (snap.empty) return true;
    const batch = deps.db.batch();
    for (const d of snap.docs) batch.delete(d.ref);
    await batch.commit();
    if (snap.size < deps.pageSize) return true;
    if (past(deps, deadline)) return false;
  }
}

/** Continue a delete. Returns true when nothing is left, false when the call should be repeated. */
export async function runDeleter(deps: Deps, lib: string, deadline: number): Promise<boolean> {
  const db = deps.db;
  await deps.hook('delete:1');

  if (!(await drain(deps, db.collection(path.invites(lib)), deadline))) return false;
  await deps.hook('delete:2');

  if (!(await drain(deps, db.collection(`libraries/${lib}/blobs`), deadline))) return false;
  await deps.hook('delete:3');

  for (;;) {
    const devs = await db.collection(path.devices(lib)).select().limit(deps.pageSize).get();
    if (devs.empty) break;
    for (const dev of devs.docs) {
      if (!(await drain(deps, dev.ref.collection('chunks'), deadline))) return false;
      await dev.ref.delete();
      if (past(deps, deadline)) return false;
    }
  }
  await deps.hook('delete:4');

  if (!(await drain(deps, db.collection(`libraries/${lib}/keys`), deadline))) return false;
  await deps.hook('delete:5');

  await db.runTransaction(async (tx) => {
    const head = await tx.get(db.doc(path.lib(lib)));
    if (head.exists && head.get('deleting')) tx.delete(head.ref);
  });
  await deps.hook('delete:6');
  return true;
}
