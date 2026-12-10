// X1, X2: membership changes racing each other and client pushes (spec §7). They check invariants, not orderings.
import { deepStrictEqual as eq, ok, strictEqual } from 'node:assert/strict';
import { describe, it } from 'node:test';
import { allowed, call, clientDb, DEV, headOf, keyDocs, L, members, pushTo, reseed, U } from './support.ts';

reseed({ a2: true });

const role = (as: string, member: string, to: string) => call('/v1/members/role', { lib: L, member, role: to }, { as });

describe('Contention', () => {
  it('X1 role changes and client pushes at the same time, 20 rounds: both kinds land', async () => {
    const e = await clientDb(U.E);
    const start = await headOf();
    let seq = start.devices[DEV.e]!;
    let retries = 0;
    for (let round = 0; round < 20; round++) {
      const change = role(U.A, U.E2, round % 2 === 0 ? 'viewer' : 'editor');
      const push = (async () => {
        const next = seq + 1;
        for (;;) {
          const h = await headOf();
          if (await allowed(pushTo(e, U.E, L, DEV.e, next, h.v + 1))) break;
          retries++;
        }
        seq = next;
      })();
      const [r] = await Promise.all([change, push]);
      strictEqual(r.status, 200, `round ${round}`);
    }
    const end = await headOf();
    strictEqual(end.v, start.v + 40);
    strictEqual(end.membersV, start.membersV + 20);
    strictEqual(end.devices[DEV.e], start.devices[DEV.e]! + 20);
    console.log(`X1: ${retries} push retries in 20 rounds`);
  });

  it('X2 ten role changes at once: invariants hold and every success is one counter step', async () => {
    const start = await headOf();
    const jobs = [
      role(U.A, U.E, 'viewer'), role(U.A, U.E, 'editor'), role(U.A, U.E2, 'viewer'), role(U.A2, U.E2, 'editor'),
      role(U.A, U.V, 'editor'), role(U.A2, U.V, 'admin'), role(U.A, U.A2, 'editor'), role(U.A2, U.A, 'editor'),
      role(U.A, U.E, 'admin'), role(U.A2, U.E, 'viewer'),
    ];
    const results = await Promise.all(jobs);
    for (const r of results) ok([200, 403].includes(r.status), `unexpected ${r.status} ${JSON.stringify(r.body)}`);
    const changed = results.filter((r) => r.status === 200 && (r.body as { changed: boolean }).changed).length;
    const end = await headOf();
    strictEqual(end.v, start.v + changed);
    strictEqual(end.membersV, start.membersV + changed);
    strictEqual(end.keyGen, start.keyGen);
    eq(await keyDocs(), ['0', '1']);
    const now = Object.values(await members());
    ok(now.includes('admin'), 'an admin is left');
    eq(now.length, 5);
  });
});
