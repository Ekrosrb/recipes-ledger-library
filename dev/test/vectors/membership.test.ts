// V1 for membership/v1 (spec §7): the shared decision-table vectors written in the app repo.
// Skipped while vectors/membership/v1 is absent and SOURCE.json does not list it. Once SOURCE.json lists it, a
// missing folder fails the run.
import { deepStrictEqual, ok, strictEqual } from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { describe, it } from 'node:test';
import { codeHash } from '../../../functions/src/codes.ts';
import { decide, type Action, type Decision, type Effect, type State } from '../../../functions/src/membership.ts';
import { bytes, json, list, sha256, VECTORS, canonical } from './files.ts';
import { join } from 'node:path';

const DIR = 'membership/v1';
const present = existsSync(join(VECTORS, DIR));
const pinned = Boolean(json('SOURCE.json').manifests?.membership);
const skip = !present && !pinned ? 'vectors/membership/v1 is not in this repo yet (scripts/pull-vectors.sh)' : false;

type Entry = { file: string; sha256: string };

// The vector format is fixed by the app repo; these two functions are the only place that maps it to decide().
const typeOf = (x: any): string => (typeof x === 'string' ? x : x.type ?? x.name ?? x.kind ?? x.action);
function toAction(a: any): Action {
  const type = typeOf(a);
  const o = typeof a === 'string' ? {} : a;
  const target = o.target ?? o.member ?? o.uid;
  switch (type) {
    case 'setRole': return { type, target, role: o.role };
    case 'remove': return { type, target };
    case 'createInvite': return { type, role: o.role, minutes: o.minutes ?? o.expiryMinutes ?? o.expiresInMinutes };
    default: return { type } as Action;
  }
}
function toState(s: any): State {
  const members = Array.isArray(s.members) ? Object.fromEntries(s.members.map((m: any) => [m.uid, m.role])) : s.members ?? {};
  const inv = s.invite;
  const out: State = {
    lib: { exists: true, createdBy: null, keyGen: 0, ...s.lib, deleting: s.lib?.deleting ?? null },
    members,
    actor: s.actor,
  };
  if (s.creator !== undefined) out.creator = s.creator;
  if (s.code !== undefined) out.code = s.code;
  if (inv !== undefined) out.invite = typeof inv === 'string' ? { status: inv, ...(s.inviteRole ? { role: s.inviteRole } : {}) } : inv;
  return out;
}
// App vectors name effects {op, member}; decide() uses {type, uid}.
const effect = (e: any): Effect => {
  if (typeof e === 'string') return { type: e } as Effect;
  const { op, member, ...rest } = e;
  return { type: op ?? e.type, ...(member !== undefined ? { uid: member } : {}), ...rest } as Effect;
};
const expected = (x: any): Decision => ('deny' in x ? { deny: x.deny } : { allow: x.allow.map(effect) });

describe('V1 membership/v1', { skip }, () => {
  it('manifest lists every file, hashes match, pinned in SOURCE.json', () => {
    const manifest: Entry[] = json(`${DIR}/manifest.json`);
    deepStrictEqual(manifest.map((e) => e.file).sort(), list(DIR).filter((f) => f !== 'manifest.json'));
    for (const e of manifest) strictEqual(sha256(bytes(`${DIR}/${e.file}`)), e.sha256, e.file);
    strictEqual(json('SOURCE.json').manifests.membership, sha256(bytes(`${DIR}/manifest.json`)));
  });

  it('files are canonical JSON (sorted keys)', () => {
    for (const f of ['decide.json', 'hash.json']) {
      const text = bytes(`${DIR}/${f}`).toString('utf8').trim();
      strictEqual(text, canonical(text), f);
    }
  });

  it('every decide.json case gives the same decision as decide()', () => {
    const cases: any[] = json(`${DIR}/decide.json`);
    ok(cases.length >= 40, `only ${cases.length} cases`);
    const names = new Set<string>();
    for (const c of cases) {
      ok(!names.has(c.name), `duplicate name ${c.name}`);
      names.add(c.name);
      deepStrictEqual(decide(toState(c.state), toAction(c.action)), expected(c.expect), c.name);
    }
    // every action type of the table is covered
    const covered = new Set(cases.map((c) => typeOf(c.action)));
    for (const t of ['create', 'join', 'setRole', 'remove', 'leave', 'deleteLibrary', 'keys', 'createInvite']) ok(covered.has(t), `no case for ${t}`);
  });

  it('every hash.json case gives the same hash as codeHash()', () => {
    const cases: Array<{ input: string; sha256: string }> = json(`${DIR}/hash.json`);
    ok(cases.length >= 3);
    for (const c of cases) strictEqual(codeHash(c.input), c.sha256, JSON.stringify(c.input));
  });
});
