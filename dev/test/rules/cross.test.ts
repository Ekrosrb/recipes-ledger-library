import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { deleteDoc, doc, getDoc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { describe, it } from 'node:test';
import { blobData, bytesN, chunkData, DEV, harness, inviteData, P, pad26, push, rename, UID } from './seed.ts';

const { env, as } = await harness();

describe('cross-cutting', () => {
  it('X1 unauthenticated: every write path is denied', async () => {
    const db = as('U');
    await assertFails(push(db, 'x', { dev: DEV.e, seq: 3 }));
    await assertFails(push(db, 'x', { dev: DEV.n, seq: 1 }));
    await assertFails(rename(db, UID.V));
    await assertFails(updateDoc(doc(db, P.lib()), { v: 6, meta: bytesN(80) }));
    await assertFails(setDoc(doc(db, P.member('x')), { uid: 'x', role: 'admin', name: null }));
    await assertFails(setDoc(doc(db, P.invite(pad26('x'))), inviteData()));
    await assertFails(setDoc(doc(db, P.device(DEV.n)), { uid: 'x', createdAt: serverTimestamp() }));
    await assertFails(setDoc(doc(db, P.chunk(DEV.e, 3)), chunkData(DEV.e)));
    await assertFails(setDoc(doc(db, P.blob('cd'.repeat(32))), blobData()));
    await assertFails(setDoc(doc(db, P.key(2)), { w: bytesN(65) }));
    await assertFails(setDoc(doc(db, 'config/server'), { api: 9 }));
    await assertFails(deleteDoc(doc(db, P.lib())));
  });

  it('X1 signed-in non-member cannot write config/server', async () => {
    await assertFails(setDoc(doc(as('A'), 'config/server'), { api: 9 }));
    await assertFails(updateDoc(doc(as('A'), 'config/server'), { api: 9 }));
  });

  it('X2 seed round-trip with rules disabled (function role)', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore() as never;
      const snap = await getDoc(doc(db, P.key(1)));
      if (!snap.exists()) throw new Error('seeded key missing');
      await assertSucceeds(setDoc(doc(db, P.member(UID.N)), { uid: UID.N, role: 'viewer', name: null }));
      await assertSucceeds(deleteDoc(doc(db, P.member(UID.N))));
    });
  });
});
