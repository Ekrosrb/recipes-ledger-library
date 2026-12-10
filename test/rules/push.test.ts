import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { deleteDoc, doc, getDoc, serverTimestamp, setDoc, updateDoc, writeBatch } from 'firebase/firestore';
import { describe, it } from 'node:test';
import { bytesN, DEV, harness, hlc, P, push, seq20, UID, type PushSpec } from './seed.ts';

const { as } = await harness();
const E = (o: PushSpec) => push(as('E'), UID.E, o);
// next push on the seeded stream: seq 3, head v 6
const next: PushSpec = { dev: DEV.e, seq: 3 };
const chunk = (over: Record<string, unknown>): PushSpec => ({ ...next, chunk: over });

describe('push', () => {
  it('P1 editor first push on a new stream: device + chunk 1 + head', () => assertSucceeds(E({ dev: DEV.n, seq: 1 })));
  it('P2 editor pushes seq 3 on the own stream', () => assertSucceeds(E(next)));

  it('P3 roles: admin allowed; viewer, non-member, removed denied', async () => {
    await assertSucceeds(push(as('A'), UID.A, { dev: DEV.a, seq: 1 }));
    await assertFails(push(as('V'), UID.V, { dev: DEV.n, seq: 1 }));
    await assertFails(push(as('N'), UID.N, { dev: DEV.n, seq: 1 }));
    await assertFails(push(as('R'), UID.R, { dev: DEV.r, seq: 2 }));
    await assertFails(push(as('U'), 'x', { dev: DEV.n, seq: 1 }));
  });

  it('P4 gap: head and chunk say seq 4 while the head is at 2', () => assertFails(E({ dev: DEV.e, seq: 4 })));
  it('P5 replay of an existing seq', () => assertFails(E({ dev: DEV.e, seq: 2, v: 6, devVal: 2 })));
  it('P6 chunk without head update', () => assertFails(E({ ...next, head: false })));
  it('P7 head update without chunk', () => assertFails(E({ ...next, chunk: null })));

  it('P8 head devices[d] +2; extra stream key; other stream', async () => {
    await assertFails(E({ ...next, devVal: 4 }));
    await assertFails(E({ ...next, devicesExtra: { [DEV.e2]: 2 } }));
    await assertFails(E({ dev: DEV.e2, seq: 2 }));
  });

  it('P9 author binding: other member stream; device uid is not the caller', async () => {
    await assertFails(E({ dev: DEV.e2, seq: 2 }));
    await assertFails(E({ dev: DEV.n, seq: 1, deviceData: { uid: UID.E2 } }));
  });

  it('P10 v unchanged, +2, stale', async () => {
    await assertFails(E({ ...next, v: 5 }));
    await assertFails(E({ ...next, v: 7 }));
    await assertSucceeds(E(next));
    await assertFails(E({ dev: DEV.e, seq: 4, v: 6 }));
    await assertSucceeds(E({ dev: DEV.e, seq: 4, v: 7 }));
  });

  it('P11 ct size: 512 KiB + 33 allowed, +1 / 32 B / string denied', async () => {
    await assertSucceeds(E(chunk({ ct: bytesN(524_321) })));
  });
  it('P11 ct 524322 B', () => assertFails(E(chunk({ ct: bytesN(524_322) }))));
  it('P11 ct 32 B', () => assertFails(E(chunk({ ct: bytesN(32) }))));
  it('P11 ct as string', () => assertFails(E(chunk({ ct: 'x'.repeat(100) }))));

  it('P12 shape: extra field, missing at, wrong at, n, gen', async () => {
    await assertFails(E(chunk({ extra: 1 })));
    await assertFails(E(chunk({ at: undefined })));
    await assertFails(E(chunk({ at: new Date(Date.now() + 60_000) })));
    await assertFails(E(chunk({ n: 0 })));
    await assertFails(E(chunk({ n: 2001 })));
    await assertFails(E(chunk({ gen: 2 })));
    await assertSucceeds(E(chunk({ gen: 0 })));
  });
  it('P12 n = 2000 and gen = keyGen are the upper limits', async () => {
    await assertSucceeds(E(chunk({ n: 2000, gen: 1 })));
  });

  it('P13 from/to: other node, from > to; seq ids', async () => {
    await assertFails(E(chunk({ from: hlc(DEV.e2, 1) })));
    await assertFails(E(chunk({ to: hlc(DEV.e2, 6) })));
    await assertFails(E(chunk({ from: hlc(DEV.e, 9), to: hlc(DEV.e, 2) })));
    await assertFails(E({ ...next, sid: '0000000000000000003' }));
    await assertFails(E({ dev: DEV.n, seq: 0, sid: '0'.repeat(20), devVal: 0 }));
    await assertFails(E({ dev: DEV.n, seq: 1, sid: '00009007199254740992', devVal: 9007199254740992 }));
  });

  it('P14 w points at another seq or stream', async () => {
    await assertFails(E({ ...next, w: { d: DEV.e, s: seq20(4) } }));
    await assertFails(E({ ...next, w: { d: DEV.e2, s: seq20(1) } }));
    await assertFails(E({ ...next, w: { d: DEV.e, s: seq20(3), x: 1 } as never }));
  });

  it('P15 a push cannot also change keyGen, membersV, fmt, minApp, meta', async () => {
    for (const [k, x] of [['keyGen', 2], ['membersV', 4], ['fmt', 2], ['minApp', 1], ['meta', bytesN(40)], ['createdBy', UID.E]] as const) {
      await assertFails(E({ ...next, headExtra: [[k, x]] }));
    }
  });

  it('P16 device create without chunk 1; bad device id; viewer creates device', async () => {
    await assertFails(setDoc(doc(as('E'), P.device(DEV.n)), { uid: UID.E, createdAt: serverTimestamp() }));
    await assertFails(E({ dev: 'ABC', seq: 1 }));
    await assertFails(E({ dev: 'abc2', seq: 1 }));
    await assertFails(push(as('V'), UID.V, { dev: DEV.n, seq: 1 }));
  });

  it('P17 append-only: no chunk or device update/delete; erasedAt is function-only', async () => {
    const db = as('E');
    await assertFails(updateDoc(doc(db, P.chunk(DEV.e, 2)), { n: 2 }));
    await assertFails(setDoc(doc(db, P.chunk(DEV.e, 2)), { n: 2 }));
    await assertFails(deleteDoc(doc(db, P.chunk(DEV.e, 2))));
    await assertFails(updateDoc(doc(db, P.device(DEV.e)), { erasedAt: serverTimestamp() }));
    await assertFails(deleteDoc(doc(db, P.device(DEV.e))));
    const admin = as('A');
    const b = writeBatch(admin);
    b.delete(doc(admin, P.device(DEV.e)));
    await assertFails(b.commit());
    await assertSucceeds(getDoc(doc(db, P.chunk(DEV.e, 2))));
  });
});
