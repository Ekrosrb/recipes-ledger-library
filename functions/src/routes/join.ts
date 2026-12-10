// POST /v1/join (spec §4.2).
import { timingSafeEqual } from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';
import { codeHash, isRole } from '../codes.ts';
import { ApiError } from '../errors.ts';
import { decide, type InviteStatus, type Role } from '../membership.ts';
import { applyMembership, load, path, stateOf, txReader } from '../store/library.ts';
import { id26, type Handler } from './types.ts';

const sameHash = (a: string, b: unknown): boolean =>
  typeof b === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export const join: Handler = async ({ deps, uid, body }) => {
  const lib = id26(body, 'lib');
  const inviteId = id26(body, 'invite');
  const secret = id26(body, 'secret');
  const db = deps.db;

  return db.runTransaction(async (tx) => {
    const now = deps.now();
    const loaded = await load(txReader(tx), db, lib);
    const inv = await tx.get(db.doc(path.invite(lib, inviteId)));

    let status: InviteStatus = 'none';
    let role: Role | undefined;
    if (inv.exists && isRole(inv.get('role')) && inv.get('role') !== 'admin') {
      role = inv.get('role') as Role;
      const exp = inv.get('expiresAt');
      if (!sameHash(codeHash(secret), inv.get('secretHash'))) status = 'wrongSecret';
      else if (!(exp instanceof Timestamp) || exp.toMillis() <= now.getTime()) status = 'expired';
      else status = 'ok';
    }

    const d = decide({ ...stateOf(loaded, uid), invite: { status, ...(role ? { role } : {}) } }, { type: 'join' });
    if ('deny' in d) throw new ApiError(d.deny);
    if (d.allow.length === 0) return { body: { lib, role: loaded.members[uid], keyGen: loaded.lib.keyGen, joined: false } };

    const keyGen = applyMembership({ deps, tx, lib, loaded, effects: d.allow, inviteId });
    const joined = d.allow.find((e) => e.type === 'addMember');
    return { body: { lib, role: joined?.type === 'addMember' ? joined.role : role, keyGen, joined: true } };
  });
};
