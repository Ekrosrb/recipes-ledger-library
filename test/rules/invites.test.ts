import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { deleteDoc, doc, serverTimestamp, setDoc, Timestamp, updateDoc } from 'firebase/firestore';
import { describe, it } from 'node:test';
import { harness, INVITE, inviteData, P, pad26, UID, type Who } from './seed.ts';

const { as } = await harness();
const NEW = pad26('newinvite');
const create = (w: Who, over: Record<string, unknown> = {}, id = NEW) => setDoc(doc(as(w), P.invite(id)), inviteData(over));
const inMs = (ms: number) => Timestamp.fromMillis(Date.now() + ms);

describe('invites', () => {
  it('I1 admin creates editor and viewer invites', async () => {
    await assertSucceeds(create('A', { role: 'editor' }));
    await assertSucceeds(create('A', { role: 'viewer' }, pad26('other')));
  });

  it('I1 expiry up to 65 minutes', async () => {
    await assertSucceeds(create('A', { expiresAt: inMs(64 * 60_000) }));
  });

  it('I2 invalid invites are denied', async () => {
    await assertFails(create('A', { role: 'admin' }));
    await assertFails(create('A', { expiresAt: inMs(2 * 3_600_000) }));
    await assertFails(create('A', { expiresAt: inMs(-60_000) }));
    await assertFails(create('A', { createdBy: UID.E }));
    await assertFails(create('A', { createdAt: Timestamp.fromMillis(Date.now() - 3_600_000) }));
    await assertFails(create('A', { extra: 1 }));
    await assertFails(create('A', { secretHash: 'F'.repeat(64) }));
    await assertFails(create('A', { secretHash: 'f'.repeat(63) }));
    await assertFails(create('A', {}, 'short'));
    await assertFails(create('A', { createdAt: undefined }));
  });

  it('I3 editor and viewer cannot create', async () => {
    await assertFails(create('E'));
    await assertFails(create('V'));
    await assertFails(create('N'));
  });

  it('I4 admin deletes; editor cannot; nobody updates', async () => {
    await assertFails(deleteDoc(doc(as('E'), P.invite())));
    await assertFails(updateDoc(doc(as('A'), P.invite()), { role: 'editor' }));
    await assertSucceeds(deleteDoc(doc(as('A'), P.invite())));
  });

  it('I2 server time is used', async () => {
    await assertSucceeds(setDoc(doc(as('A'), P.invite(NEW)), inviteData({ createdAt: serverTimestamp() })));
  });
});
