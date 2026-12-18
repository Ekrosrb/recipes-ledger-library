// Op health through the Functions emulator: the built function with its own parameters and secrets.
import { deepStrictEqual as eq, ok, strictEqual } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { DEFAULT_ANDROID_CLIENT_IDS, DEFAULT_WEB_CLIENT_ID } from '../../../../functions/src/session/clients.ts';
import { clearAll, seed } from '../support.ts';
import { client, type Client } from './callable.ts';

const healthOf = async (c: Client): Promise<any> => {
  const a = await c.call('health');
  if (!a.ok) throw new Error(JSON.stringify(a));
  return a.data;
};

const api = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', '..', '..', 'functions', 'api.json'), 'utf8')) as { min: number; max: number; version: string };

describe('health through the Functions emulator', () => {
  it('SH1 without a sign-in: the contract, all checks ok, the project parameters in place', async () => {
    await clearAll();
    await seed();
    const a = await (await client(null)).call('health');
    ok(a.ok, JSON.stringify(a));
    const h = a.data;
    eq(Object.keys(h).sort(), ['api', 'at', 'checks', 'clients', 'service', 'version']);
    strictEqual(h.service, 'recipes-ledger-library');
    strictEqual(h.version, api.version);
    eq(h.api, { min: api.min, max: api.max });
    eq(h.clients, { web: DEFAULT_WEB_CLIENT_ID, android: DEFAULT_ANDROID_CLIENT_IDS.split(',') });
    eq(h.checks, { firestore: 'ok', uidKey: 'ok', kek: 'ok', signing: 'ok', clients: 'ok' });
  });

  it('SH2 no secret, fingerprint or uid in the answer; the same for a signed-in caller', async () => {
    const text = JSON.stringify([await healthOf(await client(null)), await healthOf(await client('uid-admin'))]);
    for (const s of ['uid1', 'kek1', 'a0a1a2a3', '808182', '7c2e61769d782a97', '3c1dfb9844a4acf8', 'uid-admin', 'rl-health-probe']) ok(!text.includes(s), s);
  });

  it('SH3 the ops that need a sign-in still do', async () => {
    const c = await client(null);
    for (const op of ['create', 'join', 'role', 'remove', 'meDelete', 'deleteLibrary', 'keys', 'mine']) {
      const a = await c.call(op, {});
      ok(!a.ok);
      strictEqual(a.code, 'unauthenticated', op);
    }
  });
});
