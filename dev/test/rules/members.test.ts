import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { deleteDoc, doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { describe, it } from 'node:test';
import { bytesN, harness, P, rename, UID } from './seed.ts';

const { as } = await harness();

describe('members', () => {
  for (const w of ['V', 'E', 'A'] as const) {
    it(`M1 self rename with membersV and v bump (${w})`, () => assertSucceeds(rename(as(w), UID[w])));
  }

  it('M2 rename without head bump; head bump without rename', async () => {
    await assertFails(rename(as('V'), UID.V, { head: false }));
    await assertFails(rename(as('V'), UID.V, { member: false }));
  });

  it('M3 renaming another member', async () => {
    await assertFails(rename(as('E'), UID.E, { target: UID.V }));
    await assertFails(rename(as('A'), UID.A, { target: UID.V }));
  });

  it('M4 role changes are function-only', async () => {
    for (const w of ['V', 'E'] as const) await assertFails(updateDoc(doc(as(w), P.member(UID[w])), { role: 'admin' }));
    await assertFails(updateDoc(doc(as('A'), P.member(UID.V)), { role: 'editor' }));
    await assertFails(rename(as('V'), UID.V, { extra: { role: 'admin' } }));
  });

  it('M5 members cannot be created by clients', async () => {
    const data = (uid: string) => ({ uid, role: 'admin', name: null, joinedAt: serverTimestamp() });
    await assertFails(setDoc(doc(as('N'), P.member(UID.N)), data(UID.N)));
    await assertFails(setDoc(doc(as('A'), P.member(UID.N)), data(UID.N)));
    await assertFails(setDoc(doc(as('R'), P.member(UID.R)), data(UID.R)));
  });

  it('M6 members cannot be deleted by clients', async () => {
    await assertFails(deleteDoc(doc(as('V'), P.member(UID.V))));
    await assertFails(deleteDoc(doc(as('A'), P.member(UID.V))));
    await assertFails(deleteDoc(doc(as('A'), P.member(UID.A))));
  });

  it('M7 name caps and shape', async () => {
    await assertSucceeds(rename(as('E'), UID.E, { name: bytesN(1057, 3) }));
  });
  it('M7 name 1058 B', () => assertFails(rename(as('E'), UID.E, { name: bytesN(1058, 3) })));
  it('M7 name 32 B', () => assertFails(rename(as('E'), UID.E, { name: bytesN(32, 3) })));
  it('M7 name not bytes', () => assertFails(rename(as('E'), UID.E, { name: 'plain name'.repeat(5) })));
  it('M7 extra field', () => assertFails(rename(as('E'), UID.E, { extra: { tag: 'abcd' } })));
  it('M7 unchanged name', () => assertFails(rename(as('E'), UID.E, { name: bytesN(40) })));
});
