import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { deleteDoc, doc, setDoc, updateDoc } from 'firebase/firestore';
import { describe, it } from 'node:test';
import { blobData, bytesN, harness, P, type Who } from './seed.ts';

const { as } = await harness();
const NEW = 'cd'.repeat(32);
const create = (w: Who, over: Record<string, unknown> = {}, id = NEW) => setDoc(doc(as(w), P.blob(id)), blobData(over));

describe('blobs', () => {
  it('B1 editor creates; viewer and non-member cannot', async () => {
    await assertSucceeds(create('E'));
    await assertFails(create('V'));
    await assertFails(create('N'));
  });

  it('B2 ct caps: limit allowed, one over denied', async () => {
    await assertSucceeds(create('E', { ct: bytesN(524_321) }));
    await assertFails(create('E', { ct: bytesN(524_322) }));
    await assertFails(create('E', { ct: bytesN(32) }));
    await assertFails(create('E', { ct: 'x'.repeat(100) }));
  });

  it('B2 id must be 64 lowercase hex', async () => {
    await assertFails(create('E', {}, 'CD'.repeat(32)));
    await assertFails(create('E', {}, 'cd'.repeat(31)));
    await assertFails(create('E', {}, 'zz'.repeat(32)));
  });

  it('B2 gen <= keyGen; shape', async () => {
    await assertSucceeds(create('E', { gen: 1 }));
    await assertFails(create('E', { gen: 2 }, 'ef'.repeat(32)));
    await assertFails(create('E', { gen: -1 }, 'ef'.repeat(32)));
    await assertFails(create('E', { extra: 1 }, 'ef'.repeat(32)));
    await assertFails(create('E', { at: undefined }, 'ef'.repeat(32)));
  });

  it('B3 no overwrite, no delete', async () => {
    await assertFails(create('E', {}, P.blob().split('/').pop()));
    await assertFails(updateDoc(doc(as('E'), P.blob()), { gen: 0 }));
    await assertFails(deleteDoc(doc(as('A'), P.blob())));
  });
});
