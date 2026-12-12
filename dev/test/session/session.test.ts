// Op session with fake Google keys, a fake signer and a fake config/server. No emulator.
// fixtures.ts checks after every test that no log line or error answer holds a token, sub, salt, nonce, email or name.
import { deepStrictEqual, ok, strictEqual } from 'node:assert/strict';
import { describe, it } from 'node:test';
import { OPS } from '../../../functions/src/ops.ts';
import { EmulatorGoogleVerifier, RsaGoogleVerifier } from '../../../functions/src/session/google.ts';
import { json } from '../vectors/files.ts';
import {
  ANDROID_DEV, ANDROID_RELEASE, callOp, certSource, FakeConfig, fakeDeps, mint, NOW, nowS, nonceOf, OTHER, PROJECT, SALT, session, SUB,
  type Answer,
} from './fixtures.ts';

const uids = json('session/v1/uid.json') as { cases: Array<{ sub: string; uid: string }> };
const uidOfSub = (sub: string): string => uids.cases.find((c) => c.sub === sub)!.uid;

const refuses = (a: Answer, code: string, rpc: string, r?: string, logs?: Array<Record<string, unknown>>): void => {
  strictEqual(a.ok, false, JSON.stringify(a.body));
  strictEqual(a.code, code);
  strictEqual(a.rpc, rpc);
  deepStrictEqual(a.body, { error: { code } });
  if (logs && r) strictEqual(logs.at(-1)?.['r'], r);
};

describe('a good sign-in', () => {
  it('gives a custom token and the uid; signs once, for that uid only', async () => {
    const d = fakeDeps();
    const a = await session(d, mint());
    strictEqual(a.ok, true);
    const body = a.body as { token: string; uid: string };
    deepStrictEqual(Object.keys(body).sort(), ['token', 'uid']);
    strictEqual(body.uid, uidOfSub(SUB));
    strictEqual(body.token, `fake-custom-token-for-${body.uid}`);
    deepStrictEqual(d.signed, [body.uid]);
  });
  it('the debug client is accepted as well', async () => {
    const a = await session(fakeDeps(), mint({ claims: { azp: ANDROID_DEV } }));
    strictEqual(a.ok, true);
  });
  it('writes one line: op, the first 4 characters of the uid, ms', async () => {
    const d = fakeDeps();
    const a = await session(d, mint());
    deepStrictEqual(d.logs, [{ op: 'session', u: (a.body as { uid: string }).uid.slice(0, 4), ms: 0 }]);
  });
  it('email, name and photo are never copied: same uid for another name', async () => {
    const d = fakeDeps();
    const a = await session(d, mint());
    const b = await session(d, mint({ claims: { email: 'x@example.invalid', name: 'Another', picture: undefined } }));
    strictEqual((a.body as { uid: string }).uid, (b.body as { uid: string }).uid);
  });
  it('unknown fields in the request are ignored', async () => {
    strictEqual((await session(fakeDeps(), mint(), { extra: 1, lib: 'x' })).ok, true);
  });
});

describe('who may call', () => {
  it('only session and health work without a sign-in; every other op still needs one', async () => {
    deepStrictEqual(Object.entries(OPS).filter(([, o]) => o.auth === 'none').map(([n]) => n).sort(), ['health', 'session']);
    const d = fakeDeps();
    for (const [name, op] of Object.entries(OPS)) {
      if (op.auth === 'none') continue;
      const a = await callOp(d, { op: name, lib: 'a'.repeat(26) });
      strictEqual(a.code, 'UNAUTHENTICATED', name);
    }
  });
  it('a signed-in caller is not needed and not looked at', async () => {
    const out = await import('../../../functions/src/ops.ts').then((m) =>
      m.dispatch(fakeDeps(), { data: { op: 'session', ...(({ idToken, salt }) => ({ idToken, salt }))(mint()) }, auth: { uid: 'x', provider: 'anonymous' } }));
    strictEqual(out.ok, true);
  });
});

describe('step 1: the shape of the request', () => {
  const m = mint();
  const cases: Array<[string, Record<string, unknown>]> = [
    ['no token', { salt: SALT }],
    ['no salt', { idToken: m.idToken }],
    ['token is a number', { idToken: 5, salt: SALT }],
    ['token is too short', { idToken: 'a.b.c', salt: SALT }],
    ['token of 99 characters', { idToken: `${'a'.repeat(49)}.${'b'.repeat(48)}.`, salt: SALT }],
    ['token of 3501 characters', { idToken: `${'a'.repeat(1700)}.${'b'.repeat(1700)}.${'c'.repeat(100)}`, salt: SALT }],
    ['two parts', { idToken: `${'a'.repeat(60)}.${'b'.repeat(60)}`, salt: SALT }],
    ['four parts', { idToken: `${'a'.repeat(40)}.${'b'.repeat(40)}.${'c'.repeat(40)}.d`, salt: SALT }],
    ['characters outside base64url', { idToken: `${'a'.repeat(40)}.${'b'.repeat(40)}.${'c+'.repeat(20)}`, salt: SALT }],
    ['salt of 21', { idToken: m.idToken, salt: SALT.slice(1) }],
    ['salt of 23', { idToken: m.idToken, salt: `${SALT}A` }],
    ['salt with padding', { idToken: m.idToken, salt: `${SALT.slice(1)}=` }],
    ['salt is a number', { idToken: m.idToken, salt: 5 }],
  ];
  for (const [name, data] of cases) {
    it(name, async () => {
      const d = fakeDeps();
      refuses(await callOp(d, { op: 'session', ...data }), 'BAD_REQUEST', 'invalid-argument', 'shape', d.logs);
      deepStrictEqual(d.signed, []);
    });
  }
  it('a token of exactly 100 and exactly 3500 characters passes the shape check', async () => {
    const d = fakeDeps();
    for (const n of [100, 3500]) {
      const a = await callOp(d, { op: 'session', idToken: `${'a'.repeat(n - 2 - 40)}.${'b'.repeat(40)}.`.padEnd(n, 'c'), salt: SALT });
      strictEqual(a.code, 'TOKEN_INVALID');
      strictEqual(d.logs.at(-1)?.['r'], 'shape');
    }
  });
  it('the shape is judged before the limiter: bad requests cost no call', async () => {
    const d = fakeDeps();
    for (let i = 0; i < 100; i++) await callOp(d, { op: 'session', salt: SALT });
    strictEqual((await session(d, mint())).ok, true);
  });
});

describe('step 3: the server is set up', () => {
  it('uid key missing, malformed, or the wrong key: NOT_CONFIGURED, nothing signed', async () => {
    for (const o of [
      { uidKeyText: undefined }, { uidKeyText: '' }, { uidKeyText: 'uid1:abc' }, { config: new FakeConfig({ uidKeyFp: '0000000000000000' }) },
    ]) {
      const d = fakeDeps(o);
      refuses(await session(d, mint()), 'NOT_CONFIGURED', 'failed-precondition', 'key', d.logs);
      deepStrictEqual(d.signed, []);
    }
  });
  it('the published test uid key is refused outside the emulator', async () => {
    const d = fakeDeps({ allowTestKeys: false });
    refuses(await session(d, mint()), 'NOT_CONFIGURED', 'failed-precondition', 'key', d.logs);
    deepStrictEqual(d.logs[0], { event: 'uidKey', reason: 'testKey' });
  });
  it('no fingerprint in config/server: allowed', async () => {
    strictEqual((await session(fakeDeps({ config: new FakeConfig({}) }), mint())).ok, true);
  });
  it('Firestore unreachable: UNAVAILABLE', async () => {
    const config = new FakeConfig();
    config.fail = Object.assign(new Error('x'), { code: 14 });
    const d = fakeDeps({ config });
    refuses(await session(d, mint()), 'UNAVAILABLE', 'unavailable');
    config.fail = undefined;
    strictEqual((await session(d, mint())).ok, true);
  });
  it('client parameters missing or malformed: NOT_CONFIGURED', async () => {
    for (const o of [{ web: undefined }, { web: 'web' }, { android: undefined }, { android: 'a,b' }]) {
      const d = fakeDeps(o);
      refuses(await session(d, mint()), 'NOT_CONFIGURED', 'failed-precondition', 'client', d.logs);
    }
  });
  it('no project id: NOT_CONFIGURED', async () => {
    refuses(await session(fakeDeps({ projectId: '' }), mint()), 'NOT_CONFIGURED', 'failed-precondition');
  });
  it('one read of config/server serves every call', async () => {
    const config = new FakeConfig();
    const d = fakeDeps({ config });
    for (let i = 0; i < 4; i++) await session(d, mint({ salt: `${SALT.slice(0, 21)}${i}` }));
    strictEqual(config.reads, 1);
  });
});

describe('step 4: header, audience, client', () => {
  it('alg none and other algs: TOKEN_INVALID, reason alg', async () => {
    for (const alg of ['none', 'HS256', 'ES256']) {
      const d = fakeDeps();
      refuses(await session(d, mint({ header: { alg } })), 'TOKEN_INVALID', 'unauthenticated', 'alg', d.logs);
      deepStrictEqual(d.signed, []);
    }
  });
  it('a token that cannot be read: TOKEN_INVALID, reason shape', async () => {
    const d = fakeDeps();
    refuses(await callOp(d, { op: 'session', idToken: `${'a'.repeat(60)}.${'b'.repeat(60)}.c`, salt: SALT }), 'TOKEN_INVALID', 'unauthenticated', 'shape', d.logs);
  });
  it('another audience: WRONG_CLIENT', async () => {
    const d = fakeDeps();
    refuses(await session(d, mint({ claims: { aud: `${ANDROID_RELEASE}` } })), 'WRONG_CLIENT', 'failed-precondition', 'client', d.logs);
    refuses(await session(d, mint({ claims: { aud: undefined } })), 'WRONG_CLIENT', 'failed-precondition', 'client', d.logs);
  });
  it('azp missing, another client, the web client itself: WRONG_CLIENT', async () => {
    for (const azp of [undefined, '1-abc.apps.googleusercontent.com', 5, null, [ANDROID_RELEASE], `${ANDROID_RELEASE} `, ANDROID_RELEASE.toUpperCase()]) {
      const d = fakeDeps();
      refuses(await session(d, mint({ claims: { azp } })), 'WRONG_CLIENT', 'failed-precondition', 'client', d.logs);
      deepStrictEqual(d.signed, []);
    }
    const web = fakeDeps();
    refuses(await session(web, mint({ claims: { azp: web.clients()!.web } })), 'WRONG_CLIENT', 'failed-precondition');
  });
  it('the check is made before any certificate is fetched', async () => {
    let fetched = 0;
    const d = fakeDeps({ google: new RsaGoogleVerifier({ get: async () => (fetched++, {}) }) });
    await session(d, mint({ claims: { azp: 'x' } }));
    strictEqual(fetched, 0);
  });
});

describe('step 5: signature, issuer, expiry, certificates', () => {
  it('bad signature, other key id: TOKEN_INVALID, reason sig', async () => {
    for (const m of [mint({ key: OTHER.priv }), mint({ header: { kid: 'zz' } })]) {
      const d = fakeDeps();
      refuses(await session(d, m), 'TOKEN_INVALID', 'unauthenticated', 'sig', d.logs);
      deepStrictEqual(d.signed, []);
    }
  });
  it('other issuer: reason iss; expired: reason exp', async () => {
    const a = fakeDeps();
    refuses(await session(a, mint({ claims: { iss: 'https://evil.example' } })), 'TOKEN_INVALID', 'unauthenticated', 'iss', a.logs);
    const b = fakeDeps();
    refuses(await session(b, mint({ claims: { exp: nowS - 1 } })), 'TOKEN_INVALID', 'unauthenticated', 'exp', b.logs);
  });
  it('certificates cannot be fetched: UNAVAILABLE, reason certs', async () => {
    const d = fakeDeps({ google: new RsaGoogleVerifier({ get: async () => { throw new Error('offline'); } }) });
    refuses(await session(d, mint()), 'UNAVAILABLE', 'unavailable', 'certs', d.logs);
  });
});

describe('step 6: azp, nonce, iat, sub on the verified payload', () => {
  it('a nonce made for another project: TOKEN_INVALID, reason nonce', async () => {
    const d = fakeDeps();
    refuses(await session(d, mint({ project: 'proj-other' })), 'TOKEN_INVALID', 'unauthenticated', 'nonce', d.logs);
    deepStrictEqual(d.signed, []);
  });
  it('the project id is the server\'s own: naming another one in the request changes nothing', async () => {
    for (const field of ['projectId', 'project', 'projectID', 'aud', 'nonce']) {
      const d = fakeDeps();
      refuses(await session(d, mint({ project: 'proj-other' }), { [field]: 'proj-other' }), 'TOKEN_INVALID', 'unauthenticated', 'nonce', d.logs);
      // and a token for this project passes even when the request names another project
      strictEqual((await session(fakeDeps(), mint(), { [field]: 'proj-other' })).ok, true);
    }
  });
  it('another salt, a missing or non-string nonce: reason nonce', async () => {
    const wrong = mint();
    for (const m of [
      { ...wrong, salt: `B${SALT.slice(1)}` },
      mint({ claims: { nonce: undefined } }),
      mint({ claims: { nonce: 5 } }),
      mint({ claims: { nonce: [nonceOf(PROJECT, SALT)] } }),
      mint({ claims: { nonce: nonceOf(PROJECT, SALT).slice(0, 42) } }),
      mint({ claims: { nonce: `${nonceOf(PROJECT, SALT)}A` } }),
    ]) {
      const d = fakeDeps();
      refuses(await session(d, m), 'TOKEN_INVALID', 'unauthenticated', 'nonce', d.logs);
    }
  });
  it('the nonce is judged on the verified payload, not on what the header side said', async () => {
    // a token whose nonce is right but whose signature is wrong never reaches the nonce check
    const d = fakeDeps();
    refuses(await session(d, mint({ key: OTHER.priv })), 'TOKEN_INVALID', 'unauthenticated', 'sig', d.logs);
  });
  it('iat: 300 s old and 60 s ahead pass; 301 s old and 61 s ahead are TOKEN_STALE', async () => {
    for (const [iat, good] of [[nowS - 300, true], [nowS - 301, false], [nowS + 60, true], [nowS + 61, false], [nowS - 3000, false], [nowS + 280, false]] as const) {
      const d = fakeDeps({ at: nowS * 1000 });
      const a = await session(d, mint({ claims: { iat } }));
      if (good) strictEqual(a.ok, true, String(iat - nowS));
      else refuses(a, 'TOKEN_STALE', 'unauthenticated', 'iat', d.logs);
    }
  });
  it('iat missing or not a number: TOKEN_INVALID', async () => {
    for (const iat of [undefined, '1', null]) {
      const d = fakeDeps();
      strictEqual((await session(d, mint({ claims: { iat } }))).code, 'TOKEN_INVALID');
    }
  });
  it('sub: 1 to 255 characters of text', async () => {
    for (const sub of ['1', 'x'.repeat(255)]) strictEqual((await session(fakeDeps(), mint({ claims: { sub } }))).ok, true);
    for (const sub of ['', 'x'.repeat(256), 5, undefined, null, ['1']]) {
      const d = fakeDeps();
      refuses(await session(d, mint({ claims: { sub } })), 'TOKEN_INVALID', 'unauthenticated', 'sub', d.logs);
      deepStrictEqual(d.signed, []);
    }
  });
});

describe('limits', () => {
  it('30 calls a minute for every no-sign-in op together; refilled over time', async () => {
    const d = fakeDeps();
    for (let i = 0; i < 30; i++) strictEqual((await session(d, mint({ claims: { azp: 'x' } }))).code, 'WRONG_CLIENT', `call ${i + 1}`);
    refuses(await session(d, mint()), 'BUSY', 'resource-exhausted', 'rate', d.logs);
    refuses(await callOp(d, { op: 'health' }), 'BUSY', 'resource-exhausted', 'rate', d.logs);
    d.setNow(NOW + 2000);
    strictEqual((await session(d, mint())).ok, true);
  });
  it('6 sessions per uid in 10 minutes; another person is not affected', async () => {
    // no real Google clock needed here: unsigned tokens, judged by the fake clock
    const env = { FUNCTIONS_EMULATOR: 'true' };
    const d = fakeDeps({ google: new EmulatorGoogleVerifier(new RsaGoogleVerifier(certSource()), env, 'demo-x') });
    const go = (at: number, sub = SUB) => {
      d.setNow(at);
      return session(d, mint({ header: { alg: 'none' }, claims: { sub, iat: Math.floor(at / 1000), exp: Math.floor(at / 1000) + 3600 } }));
    };
    const t0 = NOW;
    for (let i = 0; i < 6; i++) strictEqual((await go(t0 + i * 20_000)).ok, true, `session ${i + 1}`);
    refuses(await go(t0 + 130_000), 'BUSY', 'resource-exhausted', 'rate', d.logs);
    strictEqual((await go(t0 + 131_000, 'another-person')).ok, true);
    refuses(await go(t0 + 599_000), 'BUSY', 'resource-exhausted');
    strictEqual((await go(t0 + 600_000)).ok, true);
  });
  it('a refused uid is not signed for', async () => {
    const env = { FUNCTIONS_EMULATOR: 'true' };
    const d = fakeDeps({ google: new EmulatorGoogleVerifier(new RsaGoogleVerifier(certSource()), env, 'demo-x') });
    for (let i = 0; i < 8; i++) await session(d, mint({ header: { alg: 'none' } }));
    strictEqual(d.signed.length, 6);
  });
});

describe('step 8: signing', () => {
  const failing = (e: unknown) => fakeDeps({ signer: { customToken: async () => { throw e; } } });
  it('the signer refusing is NOT_CONFIGURED, the network is UNAVAILABLE, anything else INTERNAL', async () => {
    const { ApiError } = await import('../../../functions/src/errors.ts');
    refuses(await session(failing(new ApiError('NOT_CONFIGURED', undefined, 'sign')), mint()), 'NOT_CONFIGURED', 'failed-precondition');
    refuses(await session(failing(new ApiError('UNAVAILABLE', undefined, 'sign')), mint()), 'UNAVAILABLE', 'unavailable');
    const d = failing(new Error(`token ${mint().idToken}`));
    refuses(await session(d, mint()), 'INTERNAL', 'internal');
    deepStrictEqual(d.logs, [{ op: 'session', code: 'INTERNAL', ms: 0 }]);
  });
  it('the reason of a signing failure reaches the log', async () => {
    const { ApiError } = await import('../../../functions/src/errors.ts');
    const d = failing(new ApiError('NOT_CONFIGURED', undefined, 'sign'));
    await session(d, mint());
    deepStrictEqual(d.logs, [{ op: 'session', code: 'NOT_CONFIGURED', r: 'sign', ms: 0 }]);
  });
});

describe('the log', () => {
  it('failures: op, code, r, ms. Never a uid, a lib or a secret', async () => {
    const d = fakeDeps();
    await session(d, mint({ claims: { azp: 'x' } }));
    await session(d, mint({ project: 'other' }));
    await callOp(d, { op: 'session', idToken: 'x', salt: SALT });
    deepStrictEqual(d.logs, [
      { op: 'session', code: 'WRONG_CLIENT', r: 'client', ms: 0 },
      { op: 'session', code: 'TOKEN_INVALID', r: 'nonce', ms: 0 },
      { op: 'session', code: 'BAD_REQUEST', r: 'shape', ms: 0 },
    ]);
  });
  it('the reason is not part of the answer', async () => {
    const a = await session(fakeDeps(), mint({ project: 'other' }));
    deepStrictEqual(a.body, { error: { code: 'TOKEN_INVALID' } });
  });
});

