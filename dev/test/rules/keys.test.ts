import { assertFails } from '@firebase/rules-unit-testing';
import { deleteDoc, doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { describe, it } from 'node:test';
import { bytesN, harness, P } from './seed.ts';

const { as } = await harness();

describe('keys', () => {
  it('K1 not even the admin writes wrapped keys', async () => {
    const db = as('A');
    await assertFails(setDoc(doc(db, P.key(2)), { w: bytesN(65), kekVersion: 1, at: serverTimestamp() }));
    await assertFails(updateDoc(doc(db, P.key(1)), { kekVersion: 2 }));
    await assertFails(deleteDoc(doc(db, P.key(1))));
  });
});
