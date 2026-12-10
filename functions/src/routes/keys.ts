// Op keys (D35 §6): every key generation 0..keyGen of a library, for any member.
import { isRole, type Role } from '../codes.ts';
import { ApiError } from '../errors.ts';
import { decide } from '../membership.ts';
import { libStateOf, path } from '../store/library.ts';
import { id26, type Handler } from './types.ts';

export const keys: Handler = async ({ deps, uid, body }) => {
  const lib = id26(body, 'lib');
  const db = deps.db;

  // One read-only transaction: the head, the caller's member document and the key documents see one state.
  const seen = await db.runTransaction(
    async (tx) => {
      const head = await tx.get(db.doc(path.lib(lib)));
      const me = await tx.get(db.doc(path.member(lib, uid)));
      const role: unknown = me.exists ? me.get('role') : undefined;
      const members: Record<string, Role> = isRole(role) ? { [uid]: role } : {};
      const d = decide({ lib: libStateOf(head), members, actor: uid }, { type: 'keys' });
      if ('deny' in d) throw new ApiError(d.deny);
      const read = d.allow[0];
      if (read?.type !== 'readKeys') throw new ApiError('INTERNAL');
      const snap = await tx.get(db.collection(path.keys(lib)));
      return { upTo: read.upTo, docs: new Map(snap.docs.map((x) => [x.id, x])) };
    },
    { readOnly: true },
  );

  // Membership first: a non-member never learns whether the KEK works.
  await deps.vault.ready();

  const out: Array<{ gen: number; k: string }> = [];
  for (let g = 0; g <= seen.upTo; g++) {
    const doc = seen.docs.get(String(g));
    if (!doc) {
      deps.log({ event: 'unwrap', gen: g, reason: 'missing' });
      throw new ApiError('KEY_UNAVAILABLE');
    }
    const key = deps.vault.open(lib, g, { w: doc.get('w'), kekVersion: doc.get('kekVersion') });
    out.push({ gen: g, k: key.toString('base64') });
    key.fill(0);
  }
  return { body: { lib, keyGen: seen.upTo, keys: out } };
};
