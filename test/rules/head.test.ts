import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { deleteDoc, doc, setDoc, Timestamp, updateDoc } from 'firebase/firestore';
import { describe, it } from 'node:test';
import { bytesN, harness, L2, pad26, P, UID, type Who } from './seed.ts';

const { as } = await harness();
const setMeta = (w: Who, meta: unknown) => updateDoc(doc(as(w), P.lib()), { v: 6, meta });

describe('head', () => {
  it('H1 meta: admin only', async () => {
    await assertSucceeds(setMeta('A', bytesN(80)));
    await assertFails(setMeta('E', bytesN(80)));
    await assertFails(setMeta('V', bytesN(80)));
  });

  it('H1 meta needs v + 1', async () => {
    await assertFails(updateDoc(doc(as('A'), P.lib()), { meta: bytesN(80) }));
    await assertFails(updateDoc(doc(as('A'), P.lib()), { v: 7, meta: bytesN(80) }));
  });

  it('H2 meta 4129 B allowed, 4130 B denied', async () => {
    await assertSucceeds(setMeta('A', bytesN(4129)));
    await assertFails(setMeta('A', bytesN(4130)));
    await assertFails(setMeta('A', bytesN(32)));
    await assertFails(setMeta('A', 'text'.repeat(20)));
  });

  it('H3 clients cannot set function-owned fields', async () => {
    const fields: Array<[string, unknown]> = [
      ['keyGen', 2], ['fmt', 2], ['minApp', 1], ['membersV', 4], ['createdBy', UID.E], ['createdAt', Timestamp.now()], ['adminCount', 1],
    ];
    for (const w of ['A', 'E'] as const) {
      for (const [k, x] of fields) {
        await assertFails(updateDoc(doc(as(w), P.lib()), { v: 6, [k]: x }));
        await assertFails(updateDoc(doc(as(w), P.lib()), { [k]: x }));
      }
    }
  });

  it('H4 library docs are created and deleted by the function only', async () => {
    const head = { v: 1, devices: {}, w: null, keyGen: 0, membersV: 1, meta: null, fmt: 1, minApp: 20000 };
    await assertFails(setDoc(doc(as('A'), P.lib(pad26('newlib'))), head));
    await assertFails(setDoc(doc(as('N'), P.lib(pad26('newlib'))), head));
    await assertFails(deleteDoc(doc(as('A'), P.lib())));
    await assertFails(deleteDoc(doc(as('N'), P.lib(L2))));
  });
});
