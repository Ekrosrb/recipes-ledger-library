// POST /v1/libraries (create) and POST /v1/libraries/delete (spec §4.1, §4.6).
import { Timestamp } from 'firebase-admin/firestore';
import { codeHash, isId26 } from '../codes.ts';
import { ApiError } from '../errors.ts';
import { decide, type Effect } from '../membership.ts';
import { runDeleter } from '../store/deleter.ts';
import { libStateOf, load, path, startDelete, stateOf, txReader } from '../store/library.ts';
import { id26, type Handler } from './types.ts';

export const create: Handler = async ({ deps, uid, body }) => {
  const lib = id26(body, 'lib');
  const code = body['code'];
  if (code !== undefined && !isId26(code)) throw new ApiError('BAD_REQUEST');
  const db = deps.db;
  await deps.vault.ready();

  const created = await db.runTransaction(async (tx) => {
    const now = deps.now();
    const head = await tx.get(db.doc(path.lib(lib)));
    const creator = await tx.get(db.doc(path.creator(uid)));
    let codeState: 'none' | 'valid' | 'invalid' = 'none';
    const codeRef = typeof code === 'string' ? db.doc(path.creatorCode(codeHash(code))) : null;
    if (codeRef && !creator.exists) {
      const snap = await tx.get(codeRef);
      const exp = snap.get('expiresAt');
      codeState = snap.exists && exp instanceof Timestamp && exp.toMillis() > now.getTime() ? 'valid' : 'invalid';
    }

    const d = decide(
      { lib: libStateOf(head), members: {}, actor: uid, creator: creator.exists, code: codeState },
      { type: 'create' },
    );
    if ('deny' in d) throw new ApiError(d.deny);
    if (d.allow.length === 0) return false;

    const at = Timestamp.fromDate(now);
    for (const e of d.allow as Effect[]) {
      switch (e.type) {
        case 'newLibrary':
          tx.create(head.ref, {
            v: 1, devices: {}, w: null, keyGen: 0, membersV: 1, meta: null, fmt: 1, minApp: 20000, createdAt: at, createdBy: uid,
          });
          break;
        case 'addMember':
          tx.create(db.doc(path.member(lib, e.uid)), { uid: e.uid, role: e.role, name: null, joinedAt: at });
          break;
        case 'newKeyGen':
          deps.vault.createGen(tx, lib, e.gen);
          break;
        case 'addCreator':
          tx.create(creator.ref, { addedAt: at });
          break;
        case 'consumeCode':
          if (codeRef) tx.delete(codeRef);
          break;
        default:
          break;
      }
    }
    return true;
  });

  if (created) return { body: { lib, role: 'admin', keyGen: 0, created: true } };
  const head = await db.doc(path.lib(lib)).get();
  return { body: { lib, role: 'admin', keyGen: libStateOf(head).keyGen, created: false } };
};

export const remove: Handler = async ({ deps, uid, body, deadline }) => {
  const lib = id26(body, 'lib');
  const db = deps.db;

  const effects = await db.runTransaction(async (tx) => {
    const loaded = await load(txReader(tx), db, lib);
    const d = decide(stateOf(loaded, uid), { type: 'deleteLibrary' });
    if ('deny' in d) throw new ApiError(d.deny);
    if (d.allow.some((e) => e.type === 'startDelete')) startDelete(deps, tx, loaded, uid);
    return d.allow;
  });

  if (effects.length === 0) return { body: { done: true } };
  const done = await runDeleter(deps, lib, deadline);
  return done ? { body: { done: true } } : { status: 202, body: { done: false } };
};
