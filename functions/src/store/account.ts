// The Auth record of a person who is no longer in any library of this project (spec D40 Q15).
import type { Deps } from '../deps.ts';
import { path } from './library.ts';

/** Deletes the Auth user when no library lists the uid and it is not a creator. A user that is already gone is fine. */
export async function dropAccountIfAlone(deps: Deps, uid: string): Promise<'deleted' | 'kept'> {
  const db = deps.db;
  const left = await db.collectionGroup('members').where('uid', '==', uid).limit(1).get();
  if (!left.empty) return 'kept';
  if ((await db.doc(path.creator(uid)).get()).exists) return 'kept';
  await deps.auth.deleteUser(uid);
  return 'deleted';
}
