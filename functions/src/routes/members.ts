// POST /v1/members/role and POST /v1/members/remove (spec §4.3, §4.4).
import { ApiError } from '../errors.ts';
import { decide } from '../membership.ts';
import { applyMembership, load, loadErasee, stateOf, txReader } from '../store/library.ts';
import { id26, roleField, uidField, type Handler } from './types.ts';

export const role: Handler = async ({ deps, uid, body }) => {
  const lib = id26(body, 'lib');
  const member = uidField(body, 'member');
  const to = roleField(body, 'role');
  const db = deps.db;

  return db.runTransaction(async (tx) => {
    const loaded = await load(txReader(tx), db, lib);
    const d = decide(stateOf(loaded, uid), { type: 'setRole', target: member, role: to });
    if ('deny' in d) throw new ApiError(d.deny);
    if (d.allow.length === 0) return { body: { member, role: to, changed: false } };
    applyMembership({ deps, tx, lib, loaded, effects: d.allow });
    return { body: { member, role: to, changed: true } };
  });
};

export const remove: Handler = async ({ deps, uid, body }) => {
  const lib = id26(body, 'lib');
  const member = uidField(body, 'member');
  const db = deps.db;
  await deps.vault.ready();

  return db.runTransaction(async (tx) => {
    const r = txReader(tx);
    const loaded = await load(r, db, lib);
    const erasee = await loadErasee(r, db, lib, member);
    const d = decide(stateOf(loaded, uid), { type: 'remove', target: member });
    if ('deny' in d) throw new ApiError(d.deny);
    if (d.allow.length === 0) return { body: { member, removed: false, keyGen: loaded.lib.keyGen } };
    const keyGen = applyMembership({ deps, tx, lib, loaded, effects: d.allow, erasee });
    await deps.hook('remove:written');
    return { body: { member, removed: true, keyGen } };
  });
};
