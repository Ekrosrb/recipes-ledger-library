import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { collection, doc, documentId, getDoc, getDocs, limit, orderBy, query, startAfter } from 'firebase/firestore';
import { describe, it } from 'node:test';
import { DEV, harness, INVITE, L2, P, seq20, UID, type Who } from './seed.ts';

const { as } = await harness();
const get = (w: Who, path: string) => getDoc(doc(as(w), path));
const list = (w: Who, ...path: string[]) => getDocs(collection(as(w), path.join('/')));
const check = async (allowed: Who[], denied: Who[], run: (w: Who) => Promise<unknown>) => {
  for (const w of allowed) await assertSucceeds(run(w));
  for (const w of denied) await assertFails(run(w));
};

describe('reads', () => {
  it('R1 config/server: any signed-in user', () =>
    check(['N', 'V', 'E', 'A'], ['U'], (w) => get(w, 'config/server')));

  it('R2 library doc: members only; no library list', async () => {
    await check(['V', 'E', 'A'], ['U', 'N', 'R'], (w) => get(w, P.lib()));
    await assertFails(list('A', 'libraries'));
  });

  it('R3 members get + list', async () => {
    await check(['V'], ['N', 'R'], (w) => get(w, P.member(UID.A)));
    await check(['V'], ['N', 'R'], (w) => list(w, P.lib(), 'members'));
  });

  it('R4 devices get + list', async () => {
    await check(['V'], ['N'], (w) => get(w, P.device(DEV.e)));
    await check(['V'], ['N'], (w) => list(w, P.lib(), 'devices'));
  });

  it('R5 chunks: ordered range query and get', async () => {
    const range = (w: Who) =>
      getDocs(query(collection(as(w), P.device(DEV.e), 'chunks'), orderBy(documentId()), startAfter(seq20(1)), limit(10)));
    await check(['V'], ['U', 'N', 'R'], range);
    await check(['V'], ['U', 'N', 'R'], (w) => get(w, P.chunk(DEV.e, 1)));
    const snap = await range('V');
    if (snap.size !== 1) throw new Error(`expected 1 chunk after seq 1, got ${snap.size}`);
  });

  it('R6 blobs: get for members, no list', async () => {
    await check(['V'], ['N'], (w) => get(w, P.blob()));
    await assertFails(list('A', P.lib(), 'blobs'));
  });

  it('R7 invites: admin only', async () => {
    await check(['A'], ['E', 'V'], (w) => get(w, P.invite(INVITE)));
    await check(['A'], ['E', 'V'], (w) => list(w, P.lib(), 'invites'));
  });

  it('R8 keys: nobody', async () => {
    for (const w of ['A', 'E', 'V'] as Who[]) {
      await assertFails(get(w, P.key(1)));
      await assertFails(list(w, P.lib(), 'keys'));
    }
  });

  it('R9 anything else is denied', async () => {
    for (const p of ['probe/denied', 'creators/x', 'creatorCodes/x']) await assertFails(get('A', p));
  });

  it('R10 admin of another library cannot read this one', async () => {
    await assertSucceeds(get('N', P.lib(L2)));
    await assertFails(get('N', P.lib()));
    await assertFails(get('N', P.member(UID.A)));
    await assertFails(get('N', P.chunk(DEV.e, 1)));
  });
});
