// Membership rules as plain logic (spec §3). No Firebase import, no clock, no I/O: the caller reads the state
// and applies the effects. The same table is implemented in Java in the app (shared vectors membership/v1).
import type { Role } from './codes.ts';

export type { Role };

export interface LibState {
  exists: boolean;
  deleting: { by: string } | null;
  createdBy: string | null;
  keyGen: number;
}

export type InviteStatus = 'none' | 'ok' | 'wrongSecret' | 'expired';

export interface State {
  lib: LibState;
  members: Record<string, Role>;
  actor: string;
  creator?: boolean; // create: actor has creators/{uid}
  code?: 'none' | 'valid' | 'invalid'; // create: creator code the caller sent
  invite?: { status: InviteStatus; role?: Role }; // join
}

export type Action =
  | { type: 'create' }
  | { type: 'join' }
  | { type: 'setRole'; target: string; role: Role }
  | { type: 'remove'; target: string }
  | { type: 'leave' }
  | { type: 'deleteLibrary' }
  | { type: 'keys' }
  | { type: 'createInvite'; role: string; minutes: number };

export type Effect =
  | { type: 'newLibrary' }
  | { type: 'addMember'; uid: string; role: Role }
  | { type: 'newKeyGen'; gen: number }
  | { type: 'consumeCode' }
  | { type: 'addCreator' }
  | { type: 'consumeInvite' }
  | { type: 'setRole'; uid: string; role: Role }
  | { type: 'erase'; uid: string }
  | { type: 'continueDelete' }
  | { type: 'deleteLibrary' }
  | { type: 'startDelete' }
  | { type: 'readKeys'; upTo: number };

export type DenyCode =
  | 'NOT_ALLOWED'
  | 'NOT_MEMBER'
  | 'MEMBER_GONE'
  | 'LAST_ADMIN'
  | 'SOLE_ADMIN'
  | 'LIBRARY_EXISTS'
  | 'INVITE_INVALID'
  | 'CREATOR_CODE_INVALID'
  | 'BAD_REQUEST';

export type Decision = { allow: Effect[] } | { deny: DenyCode };

const allow = (...effects: Effect[]): Decision => ({ allow: effects });
const deny = (code: DenyCode): Decision => ({ deny: code });

const adminCount = (s: State): number => Object.values(s.members).filter((r) => r === 'admin').length;
const isMember = (s: State, uid: string): boolean => Object.hasOwn(s.members, uid);
const live = (s: State): boolean => s.lib.exists && !s.lib.deleting;

export const MAX_INVITE_MINUTES = 65;

export function decide(s: State, a: Action): Decision {
  const { actor, lib } = s;
  switch (a.type) {
    case 'create': {
      if (lib.exists && lib.createdBy === actor && !lib.deleting) return allow();
      if (lib.exists) return deny('LIBRARY_EXISTS');
      const fresh: Effect[] = [
        { type: 'newLibrary' },
        { type: 'addMember', uid: actor, role: 'admin' },
        { type: 'newKeyGen', gen: 0 },
      ];
      if (s.creator) return allow(...fresh);
      if (s.code === 'valid') return allow(...fresh, { type: 'consumeCode' }, { type: 'addCreator' });
      if (s.code === 'invalid') return deny('CREATOR_CODE_INVALID');
      return deny('NOT_ALLOWED');
    }

    case 'join': {
      if (!live(s)) return deny('INVITE_INVALID');
      if (isMember(s, actor)) return allow();
      const inv = s.invite;
      if (!inv || inv.status !== 'ok' || !inv.role) return deny('INVITE_INVALID');
      return allow({ type: 'addMember', uid: actor, role: inv.role }, { type: 'consumeInvite' });
    }

    case 'setRole': {
      if (!live(s) || !isMember(s, actor)) return deny('NOT_MEMBER');
      if (s.members[actor] !== 'admin') return deny('NOT_ALLOWED');
      if (!isMember(s, a.target)) return deny('MEMBER_GONE');
      const current = s.members[a.target];
      if (current === a.role) return allow();
      if (current === 'admin' && a.role !== 'admin' && adminCount(s) === 1) return deny('LAST_ADMIN');
      return allow({ type: 'setRole', uid: a.target, role: a.role });
    }

    case 'remove': {
      if (!live(s) || !isMember(s, actor)) return deny('NOT_MEMBER');
      if (s.members[actor] !== 'admin') return deny('NOT_ALLOWED');
      if (a.target === actor) return deny('NOT_ALLOWED');
      if (!isMember(s, a.target)) return allow();
      return allow({ type: 'erase', uid: a.target }, { type: 'newKeyGen', gen: lib.keyGen + 1 });
    }

    case 'leave': {
      if (lib.exists && lib.deleting?.by === actor) return allow({ type: 'continueDelete' });
      if (!live(s) || !isMember(s, actor)) return allow();
      const uids = Object.keys(s.members);
      if (uids.length === 1) return allow({ type: 'deleteLibrary' });
      if (s.members[actor] === 'admin' && adminCount(s) === 1) return deny('SOLE_ADMIN');
      return allow({ type: 'erase', uid: actor }, { type: 'newKeyGen', gen: lib.keyGen + 1 });
    }

    case 'deleteLibrary': {
      if (!lib.exists) return allow();
      if (lib.deleting?.by === actor) return allow({ type: 'continueDelete' });
      if (!isMember(s, actor)) return deny('NOT_MEMBER');
      if (s.members[actor] !== 'admin') return deny('NOT_ALLOWED');
      return allow({ type: 'startDelete' });
    }

    case 'keys': {
      if (!live(s) || !isMember(s, actor)) return deny('NOT_MEMBER');
      return allow({ type: 'readKeys', upTo: s.lib.keyGen });
    }

    case 'createInvite': {
      if (s.members[actor] !== 'admin') return deny('NOT_ALLOWED');
      if ((a.role !== 'editor' && a.role !== 'viewer') || !(a.minutes <= MAX_INVITE_MINUTES)) return deny('BAD_REQUEST');
      return allow();
    }
  }
}
