// decide() against the decision table of the spec (§3), one case per row plus edges. No emulator.
import { deepStrictEqual, ok } from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decide, type Action, type Decision, type Effect, type LibState, type Role, type State } from '../../../functions/src/membership.ts';

const A = 'a', A2 = 'a2', E = 'e', V = 'v', X = 'x';
const live = (over: Partial<LibState> = {}): LibState => ({ exists: true, deleting: null, createdBy: A, keyGen: 2, ...over });
const gone: LibState = { exists: false, deleting: null, createdBy: null, keyGen: 0 };
const st = (actor: string, members: Record<string, Role>, lib: LibState = live(), extra: Partial<State> = {}): State => ({
  lib, members, actor, ...extra,
});
const group: Record<string, Role> = { [A]: 'admin', [E]: 'editor', [V]: 'viewer' };
const two: Record<string, Role> = { [A]: 'admin', [A2]: 'admin', [E]: 'editor' };
const allow = (...e: Effect[]): Decision => ({ allow: e });
const deny = (c: string): Decision => ({ deny: c as never });
const fresh: Effect[] = [{ type: 'newLibrary' }, { type: 'addMember', uid: X, role: 'admin' }, { type: 'newKeyGen', gen: 0 }];

type Row = [string, State, Action, Decision];

const rows: Row[] = [
  // create
  ['create: repeat by creator', st(A, {}), { type: 'create' }, allow()],
  ['create: lib taken by someone else', st(X, {}), { type: 'create' }, deny('LIBRARY_EXISTS')],
  ['create: lib being deleted, even by its creator', st(A, {}, live({ deleting: { by: A } })), { type: 'create' }, deny('LIBRARY_EXISTS')],
  ['create: creator', st(X, {}, gone, { creator: true }), { type: 'create' }, allow(...fresh)],
  ['create: creator, code ignored', st(X, {}, gone, { creator: true, code: 'invalid' }), { type: 'create' }, allow(...fresh)],
  ['create: valid code', st(X, {}, gone, { creator: false, code: 'valid' }), { type: 'create' }, allow(...fresh, { type: 'consumeCode' }, { type: 'addCreator' })],
  ['create: invalid code', st(X, {}, gone, { creator: false, code: 'invalid' }), { type: 'create' }, deny('CREATOR_CODE_INVALID')],
  ['create: no creator, no code', st(X, {}, gone, { creator: false, code: 'none' }), { type: 'create' }, deny('NOT_ALLOWED')],
  ['create: nothing given', st(X, {}, gone), { type: 'create' }, deny('NOT_ALLOWED')],
  // join
  ['join: lib missing', st(X, {}, gone, { invite: { status: 'ok', role: 'editor' } }), { type: 'join' }, deny('INVITE_INVALID')],
  ['join: lib deleting', st(X, {}, live({ deleting: { by: A } }), { invite: { status: 'ok', role: 'editor' } }), { type: 'join' }, deny('INVITE_INVALID')],
  ['join: already a member keeps role, invite kept', st(E, group, live(), { invite: { status: 'ok', role: 'viewer' } }), { type: 'join' }, allow()],
  ['join: member with a bad invite is still fine', st(E, group, live(), { invite: { status: 'none' } }), { type: 'join' }, allow()],
  ['join: no invite', st(X, group, live(), { invite: { status: 'none' } }), { type: 'join' }, deny('INVITE_INVALID')],
  ['join: wrong secret', st(X, group, live(), { invite: { status: 'wrongSecret', role: 'editor' } }), { type: 'join' }, deny('INVITE_INVALID')],
  ['join: expired', st(X, group, live(), { invite: { status: 'expired', role: 'editor' } }), { type: 'join' }, deny('INVITE_INVALID')],
  ['join: no invite state at all', st(X, group), { type: 'join' }, deny('INVITE_INVALID')],
  ['join: ok as editor', st(X, group, live(), { invite: { status: 'ok', role: 'editor' } }), { type: 'join' }, allow({ type: 'addMember', uid: X, role: 'editor' }, { type: 'consumeInvite' })],
  ['join: ok as viewer', st(X, group, live(), { invite: { status: 'ok', role: 'viewer' } }), { type: 'join' }, allow({ type: 'addMember', uid: X, role: 'viewer' }, { type: 'consumeInvite' })],
  // setRole
  ['setRole: lib missing', st(A, group, gone), { type: 'setRole', target: E, role: 'viewer' }, deny('NOT_MEMBER')],
  ['setRole: lib deleting', st(A, group, live({ deleting: { by: A } })), { type: 'setRole', target: E, role: 'viewer' }, deny('NOT_MEMBER')],
  ['setRole: actor not a member', st(X, group), { type: 'setRole', target: E, role: 'viewer' }, deny('NOT_MEMBER')],
  ['setRole: editor', st(E, group), { type: 'setRole', target: V, role: 'editor' }, deny('NOT_ALLOWED')],
  ['setRole: viewer', st(V, group), { type: 'setRole', target: V, role: 'admin' }, deny('NOT_ALLOWED')],
  ['setRole: target gone', st(A, group), { type: 'setRole', target: X, role: 'viewer' }, deny('MEMBER_GONE')],
  ['setRole: same role', st(A, group), { type: 'setRole', target: E, role: 'editor' }, allow()],
  ['setRole: same role on the last admin', st(A, group), { type: 'setRole', target: A, role: 'admin' }, allow()],
  ['setRole: demote the last admin (self)', st(A, group), { type: 'setRole', target: A, role: 'editor' }, deny('LAST_ADMIN')],
  ['setRole: demote one of two admins', st(A, two), { type: 'setRole', target: A2, role: 'viewer' }, allow({ type: 'setRole', uid: A2, role: 'viewer' })],
  ['setRole: self-demote with another admin', st(A, two), { type: 'setRole', target: A, role: 'editor' }, allow({ type: 'setRole', uid: A, role: 'editor' })],
  ['setRole: promote', st(A, group), { type: 'setRole', target: V, role: 'admin' }, allow({ type: 'setRole', uid: V, role: 'admin' })],
  // remove
  ['remove: lib missing', st(A, group, gone), { type: 'remove', target: E }, deny('NOT_MEMBER')],
  ['remove: lib deleting', st(A, group, live({ deleting: { by: A } })), { type: 'remove', target: E }, deny('NOT_MEMBER')],
  ['remove: actor not a member', st(X, group), { type: 'remove', target: E }, deny('NOT_MEMBER')],
  ['remove: editor', st(E, group), { type: 'remove', target: V }, deny('NOT_ALLOWED')],
  ['remove: self', st(A, group), { type: 'remove', target: A }, deny('NOT_ALLOWED')],
  ['remove: self, not a member decided first', st(X, group), { type: 'remove', target: X }, deny('NOT_MEMBER')],
  ['remove: target already gone', st(A, group), { type: 'remove', target: X }, allow()],
  ['remove: member rotates the key', st(A, group), { type: 'remove', target: E }, allow({ type: 'erase', uid: E }, { type: 'newKeyGen', gen: 3 })],
  ['remove: another admin', st(A, two), { type: 'remove', target: A2 }, allow({ type: 'erase', uid: A2 }, { type: 'newKeyGen', gen: 3 })],
  // leave
  ['leave: repeat of a sole-member leave', st(X, {}, live({ deleting: { by: X } })), { type: 'leave' }, allow({ type: 'continueDelete' })],
  ['leave: deleting by someone else', st(E, group, live({ deleting: { by: A } })), { type: 'leave' }, allow()],
  ['leave: lib missing', st(E, group, gone), { type: 'leave' }, allow()],
  ['leave: not a member', st(X, group), { type: 'leave' }, allow()],
  ['leave: only member', st(A, { [A]: 'admin' }), { type: 'leave' }, allow({ type: 'deleteLibrary' })],
  ['leave: only member, editor', st(E, { [E]: 'editor' }), { type: 'leave' }, allow({ type: 'deleteLibrary' })],
  ['leave: sole admin with others', st(A, group), { type: 'leave' }, deny('SOLE_ADMIN')],
  ['leave: one of two admins', st(A, two), { type: 'leave' }, allow({ type: 'erase', uid: A }, { type: 'newKeyGen', gen: 3 })],
  ['leave: editor', st(E, group), { type: 'leave' }, allow({ type: 'erase', uid: E }, { type: 'newKeyGen', gen: 3 })],
  // deleteLibrary
  ['delete: lib missing', st(X, {}, gone), { type: 'deleteLibrary' }, allow()],
  ['delete: continue own delete', st(A, {}, live({ deleting: { by: A } })), { type: 'deleteLibrary' }, allow({ type: 'continueDelete' })],
  ['delete: not a member', st(X, group), { type: 'deleteLibrary' }, deny('NOT_MEMBER')],
  ['delete: deleting by someone else, not a member', st(X, {}, live({ deleting: { by: A } })), { type: 'deleteLibrary' }, deny('NOT_MEMBER')],
  ['delete: editor', st(E, group), { type: 'deleteLibrary' }, deny('NOT_ALLOWED')],
  ['delete: admin', st(A, group), { type: 'deleteLibrary' }, allow({ type: 'startDelete' })],
  // keys
  ['keys: member', st(V, group), { type: 'keys' }, allow({ type: 'readKeys', upTo: 2 })],
  ['keys: not a member', st(X, group), { type: 'keys' }, deny('NOT_MEMBER')],
  ['keys: deleting', st(V, group, live({ deleting: { by: A } })), { type: 'keys' }, deny('NOT_MEMBER')],
  ['keys: lib missing', st(V, group, gone), { type: 'keys' }, deny('NOT_MEMBER')],
  // createInvite
  ['invite: editor, 60 min', st(A, group), { type: 'createInvite', role: 'editor', minutes: 60 }, allow()],
  ['invite: 65 min is the limit', st(A, group), { type: 'createInvite', role: 'viewer', minutes: 65 }, allow()],
  ['invite: not admin', st(E, group), { type: 'createInvite', role: 'viewer', minutes: 60 }, deny('NOT_ALLOWED')],
  ['invite: not a member', st(X, group), { type: 'createInvite', role: 'viewer', minutes: 60 }, deny('NOT_ALLOWED')],
  ['invite: admin role', st(A, group), { type: 'createInvite', role: 'admin', minutes: 60 }, deny('BAD_REQUEST')],
  ['invite: unknown role', st(A, group), { type: 'createInvite', role: 'owner', minutes: 60 }, deny('BAD_REQUEST')],
  ['invite: 66 min', st(A, group), { type: 'createInvite', role: 'viewer', minutes: 66 }, deny('BAD_REQUEST')],
  ['invite: NaN minutes', st(A, group), { type: 'createInvite', role: 'viewer', minutes: NaN }, deny('BAD_REQUEST')],
];

describe('decide', () => {
  for (const [name, state, action, expected] of rows) {
    it(name, () => deepStrictEqual(decide(state, action), expected));
  }

  it('does not change its input', () => {
    const s = st(A, group);
    const before = JSON.stringify(s);
    decide(s, { type: 'remove', target: E });
    deepStrictEqual(JSON.stringify(s), before);
  });

  it('invariants: after any allow there is an admin left, keyGen only grows, a removed uid has no role', () => {
    const actors = [A, A2, E, V, X];
    const sets: Array<Record<string, Role>> = [group, two, { [A]: 'admin' }, { [E]: 'editor' }, {}];
    const actions: Action[] = [
      ...actors.flatMap((t): Action[] => [{ type: 'remove', target: t }, ...(['admin', 'editor', 'viewer'] as const).map((role): Action => ({ type: 'setRole', target: t, role }))]),
      { type: 'leave' },
    ];
    let allowed = 0;
    for (const members of sets) for (const actor of actors) for (const action of actions) {
      const d = decide(st(actor, members), action);
      if (!('allow' in d)) continue;
      allowed++;
      const next: Record<string, Role> = { ...members };
      let gen = 2;
      let deleted = false;
      for (const e of d.allow) {
        if (e.type === 'setRole') next[e.uid] = e.role;
        if (e.type === 'erase') delete next[e.uid];
        if (e.type === 'newKeyGen') { ok(e.gen > gen); gen = e.gen; }
        if (e.type === 'deleteLibrary') deleted = true;
        if (e.type === 'erase') ok(d.allow.some((x) => x.type === 'newKeyGen'), 'erase always rotates');
      }
      if (!deleted && Object.values(members).includes('admin')) ok(Object.values(next).includes('admin'), `${actor} ${JSON.stringify(action)} on ${JSON.stringify(members)}`);
    }
    ok(allowed > 20);
  });
});
