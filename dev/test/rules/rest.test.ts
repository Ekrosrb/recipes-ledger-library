// REST shape: what the app's transport really sends (spec §1.5): backtick-quoted field paths, an exists=false
// precondition and a REQUEST_TIME transform, with an unsigned emulator ID token.
import { deepStrictEqual, ok, strictEqual } from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEV, harness, L, P, seq20, UID } from './seed.ts';

await harness();

const BASE = `http://${process.env.FIRESTORE_EMULATOR_HOST}/v1/projects/demo-rl/databases/(default)/documents`;
const NAME = (p: string) => `projects/demo-rl/databases/(default)/documents/${p}`;
const b64url = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = (uid: string) =>
  [b64url({ alg: 'none', typ: 'JWT' }), b64url({ iss: 'https://securetoken.google.com/demo-rl', aud: 'demo-rl', sub: uid, user_id: uid, auth_time: 1, iat: 1, exp: 4102444800, firebase: { identities: {}, sign_in_provider: 'custom' } }), ''].join('.');

async function call(method: string, path: string, uid: string, body?: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { authorization: `Bearer ${token(uid)}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

const bytesValue = Buffer.alloc(100, 1).toString('base64');
const hlcOf = (ms: string) => `0192a4c3e5f${ms}.0000.${DEV.e}`;
const pushCommit = (seq: number, v: number) => ({
  writes: [
    {
      update: {
        name: NAME(P.chunk(DEV.e, seq)),
        fields: { ct: { bytesValue }, gen: { integerValue: '1' }, from: { stringValue: hlcOf('1') }, to: { stringValue: hlcOf('6') }, n: { integerValue: '3' } },
      },
      currentDocument: { exists: false },
      updateTransforms: [{ fieldPath: 'at', setToServerValue: 'REQUEST_TIME' }],
    },
    {
      update: {
        name: NAME(P.lib()),
        fields: {
          v: { integerValue: String(v) },
          devices: { mapValue: { fields: { [DEV.e]: { integerValue: String(seq) } } } },
          w: { mapValue: { fields: { d: { stringValue: DEV.e }, s: { stringValue: seq20(seq) } } } },
        },
      },
      updateMask: { fieldPaths: ['v', `devices.\`${DEV.e}\``, 'w'] },
    },
  ],
});

describe('rest', () => {
  it('W1 push commit with a digit-leading stream key, precondition and REQUEST_TIME', async () => {
    ok(/^[0-9]/.test(DEV.e));
    const r = await call('POST', ':commit', UID.E, pushCommit(3, 6));
    strictEqual(r.status, 200, JSON.stringify(r.json));
    const head = await call('GET', `/${P.lib()}`, UID.E);
    strictEqual(head.json.fields.devices.mapValue.fields[DEV.e].integerValue, '3');
    strictEqual(head.json.fields.v.integerValue, '6');
  });

  it('W2 replayed commit is rejected; the stored chunk can be read back', async () => {
    strictEqual((await call('POST', ':commit', UID.E, pushCommit(3, 6))).status, 200);
    const replay = await call('POST', ':commit', UID.E, pushCommit(3, 6));
    // The transport maps this status (spec §1.5); recorded here so a change in the emulator or rules is noticed.
    strictEqual(replay.status, 403, JSON.stringify(replay.json));
    strictEqual(replay.json.error.status, 'PERMISSION_DENIED');
    const stored = await call('GET', `/${P.chunk(DEV.e, 3)}`, UID.E);
    strictEqual(stored.status, 200);
    strictEqual(stored.json.fields.ct.bytesValue, bytesValue);
    deepStrictEqual(Object.keys(stored.json.fields).sort(), ['at', 'ct', 'from', 'gen', 'n', 'to']);
  });

  it('W3 probe/denied with a valid token is PERMISSION_DENIED', async () => {
    const r = await call('GET', '/probe/denied', UID.A);
    strictEqual(r.status, 403);
    strictEqual(r.json.error.status, 'PERMISSION_DENIED');
    const lib = await call('GET', `/libraries/${L}`, UID.A);
    strictEqual(lib.status, 200);
  });
});
