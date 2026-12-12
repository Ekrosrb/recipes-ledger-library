// The Google token check against local RSA keys, and which verifier a project gets. No emulator.
// The first group pins what google-auth-library 11.4.0 checks, so the session op knows what it can leave to it.
import { deepStrictEqual, ok, rejects, strictEqual } from 'node:assert/strict';
import { describe, it } from 'node:test';
import { realDeps } from '../../../functions/src/deps.ts';
import {
  createVerifier, EmulatorGoogleVerifier, ISSUERS, peek, RsaGoogleVerifier, unsignedAllowed,
} from '../../../functions/src/session/google.ts';
import { certSource, certsOf, GOOGLE, KID, mint, NOW, nowS, OTHER, WEB } from './fixtures.ts';

const rsa = new RsaGoogleVerifier(certSource());
const verify = (m: ReturnType<typeof mint>, aud = WEB) => rsa.verify(m.idToken, aud, NOW);
const refusedWith = async (p: Promise<unknown>, code: string, reason: string): Promise<void> => {
  await rejects(p, (e: { code?: string; reason?: string; message?: string }) => {
    strictEqual(e.code, code);
    strictEqual(e.reason, reason);
    strictEqual(e.message, code); // never the library's text
    return true;
  });
};

describe('RS256 verifier', () => {
  it('a good token gives its payload, extra fields included', async () => {
    const m = mint();
    deepStrictEqual(await verify(m), m.payload);
  });
  it('both issuer spellings are accepted, others are not', async () => {
    for (const iss of ISSUERS) ok(await verify(mint({ claims: { iss } })));
    for (const iss of ['https://accounts.google.com/', 'accounts.google.com.evil.example', 'https://evil.example', '', undefined, 5]) {
      await refusedWith(verify(mint({ claims: { iss } })), 'TOKEN_INVALID', 'iss');
    }
  });
  it('the audience must be the web client', async () => {
    await refusedWith(verify(mint({ claims: { aud: 'other' } })), 'TOKEN_INVALID', 'client');
    await refusedWith(verify(mint({ claims: { aud: [WEB] } })), 'TOKEN_INVALID', 'client');
    await refusedWith(verify(mint({ claims: { aud: undefined } })), 'TOKEN_INVALID', 'client');
  });
  it('signature: another key, another key id, no key id, a tampered payload', async () => {
    await refusedWith(verify(mint({ key: OTHER.priv })), 'TOKEN_INVALID', 'sig');
    await refusedWith(verify(mint({ header: { kid: 'other' } })), 'TOKEN_INVALID', 'sig');
    await refusedWith(verify(mint({ header: { kid: undefined } })), 'TOKEN_INVALID', 'sig');
    const m = mint();
    const [h, , s] = m.idToken.split('.') as [string, string, string];
    const p = Buffer.from(JSON.stringify({ ...m.payload, sub: 'someone-else' })).toString('base64url');
    await refusedWith(rsa.verify(`${h}.${p}.${s}`, WEB, NOW), 'TOKEN_INVALID', 'sig');
  });
  it('alg none, HS256 and other algs never get to the library', async () => {
    for (const alg of ['none', 'HS256', 'RS384', 'ES256', undefined]) {
      await refusedWith(verify(mint({ header: { alg } })), 'TOKEN_INVALID', 'alg');
    }
    await refusedWith(rsa.verify('abc.def.ghi', WEB, NOW), 'TOKEN_INVALID', 'alg');
  });
  it('expired (our own check, exp > now), and a missing exp', async () => {
    await refusedWith(verify(mint({ claims: { exp: nowS - 1 } })), 'TOKEN_INVALID', 'exp');
    ok(await verify(mint({ claims: { exp: nowS + 5 } })));
    await refusedWith(verify(mint({ claims: { exp: undefined } })), 'TOKEN_INVALID', 'exp');
  });
  it('the certificate source failing is UNAVAILABLE', async () => {
    const down = new RsaGoogleVerifier({ get: async () => { throw new Error('connect ECONNREFUSED secret-text'); } });
    await refusedWith(down.verify(mint().idToken, WEB, NOW), 'UNAVAILABLE', 'certs');
  });
  it('several keys: the one named by kid is used', async () => {
    const two = new RsaGoogleVerifier(certSource(certsOf(['a', OTHER.pem], [KID, GOOGLE.pem])));
    ok(await two.verify(mint().idToken, WEB, NOW));
    await refusedWith(two.verify(mint({ key: OTHER.priv }).idToken, WEB, NOW), 'TOKEN_INVALID', 'sig');
  });
});

// U5: what the library does by itself (found by running it; the docs list no claims).
describe('what google-auth-library checks (U5)', () => {
  const library = (claims: Record<string, unknown>) => verify(mint({ claims }));
  it('exp and iat must exist; exp may be 5 minutes past; iat may be 5 minutes ahead; exp at most a day ahead', async () => {
    await refusedWith(library({ iat: undefined }), 'TOKEN_INVALID', 'sig');
    await refusedWith(library({ exp: undefined }), 'TOKEN_INVALID', 'exp');
    await refusedWith(library({ exp: nowS + 2 * 86_400 }), 'TOKEN_INVALID', 'sig');
    ok(await library({ iat: nowS + 200 }));
    // beyond the five minutes the library says no; the op keeps its own tighter limits (-300 s / +60 s) on top
    await refusedWith(library({ iat: nowS + 400 }), 'TOKEN_INVALID', 'iat');
  });
  it('the age of the token is not checked: an old iat passes the library', async () => {
    ok(await library({ iat: nowS - 7200 }));
  });
  it('azp, nonce and sub are not checked at all', async () => {
    ok(await library({ azp: undefined, nonce: undefined, sub: undefined }));
  });
  it('its errors carry token text, so the verifier never passes them on', async () => {
    const { OAuth2Client } = await import('google-auth-library');
    const m = mint({ key: OTHER.priv });
    const err = await new OAuth2Client()
      .verifySignedJwtWithCertsAsync(m.idToken, certsOf([KID, GOOGLE.pem]), WEB, ISSUERS)
      .then(() => undefined, (e: Error) => e);
    ok(err instanceof Error);
    ok(err.message.includes(m.idToken.split('.')[0]!), 'the library message holds the token');
    await refusedWith(verify(m), 'TOKEN_INVALID', 'sig');
  });
});

describe('peek', () => {
  it('reads header and payload without checking', () => {
    const m = mint({ header: { alg: 'none' } });
    deepStrictEqual(peek(m.idToken)?.payload, m.payload);
    strictEqual(peek(m.idToken)?.header['alg'], 'none');
  });
  it('anything else is undefined', () => {
    const j = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');
    for (const t of ['', 'a.b', 'a.b.c.d', 'a.b.c', `${j({})}.${j([1])}.x`, `${j('s')}.${j({})}.x`, `${j({})}.@@@.x`]) {
      strictEqual(peek(t), undefined, t);
    }
  });
});

describe('the verifier without a signature', () => {
  const env = { FUNCTIONS_EMULATOR: 'true' };
  const emu = new EmulatorGoogleVerifier(rsa, env, 'demo-rl');
  const none = (claims: Record<string, unknown> = {}) => mint({ header: { alg: 'none' }, claims });

  it('only the Functions emulator on a demo project', () => {
    ok(unsignedAllowed({ FUNCTIONS_EMULATOR: 'true' }, 'demo-rl'));
    ok(unsignedAllowed({ FUNCTIONS_EMULATOR: 'true' }, 'demo-'));
    for (const [e, p] of [
      [{}, 'demo-rl'], [{ FUNCTIONS_EMULATOR: 'false' }, 'demo-rl'], [{ FUNCTIONS_EMULATOR: 'TRUE' }, 'demo-rl'],
      [{ FUNCTIONS_EMULATOR: '1' }, 'demo-rl'], [{ FUNCTIONS_EMULATOR: 'true' }, 'my-project'], [{ FUNCTIONS_EMULATOR: 'true' }, 'xdemo-rl'],
      [{ FUNCTIONS_EMULATOR: 'true' }, 'Demo-rl'], [{ FUNCTIONS_EMULATOR: 'true' }, ''], [{ FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' }, 'demo-rl'],
      [{ FUNCTIONS_EMULATOR: undefined }, 'demo-rl'],
    ] as Array<[Record<string, string | undefined>, string]>) {
      ok(!unsignedAllowed(e, p), `${JSON.stringify(e)} ${p}`);
    }
  });
  it('createVerifier picks the unsigned one only then', () => {
    deepStrictEqual([...createVerifier(certSource(), env, 'demo-rl').algs], ['RS256', 'none']);
    for (const [e, p] of [[{}, 'demo-rl'], [env, 'prod-project'], [{ FUNCTIONS_EMULATOR: 'false' }, 'demo-rl']] as Array<[Record<string, string>, string]>) {
      deepStrictEqual([...createVerifier(certSource(), e, p).algs], ['RS256']);
    }
  });
  it('it refuses to be built anywhere else', () => {
    for (const [e, p] of [[{}, 'demo-rl'], [env, 'prod-project']] as Array<[Record<string, string>, string]>) {
      ok(((): boolean => { try { new EmulatorGoogleVerifier(rsa, e, p); return false; } catch { return true; } })());
    }
  });
  it('realDeps follows the same rule, whatever else is set', () => {
    const was = process.env['FUNCTIONS_EMULATOR'];
    try {
      process.env['FUNCTIONS_EMULATOR'] = 'true';
      deepStrictEqual([...realDeps({ projectId: 'demo-unit' }).google.algs], ['RS256', 'none']);
      deepStrictEqual([...realDeps({ projectId: 'ekros-prod-like' }).google.algs], ['RS256']);
      process.env['FUNCTIONS_EMULATOR'] = 'false';
      deepStrictEqual([...realDeps({ projectId: 'demo-unit' }).google.algs], ['RS256']);
      delete process.env['FUNCTIONS_EMULATOR'];
      deepStrictEqual([...realDeps({ projectId: 'demo-unit' }).google.algs], ['RS256']);
    } finally {
      if (was === undefined) delete process.env['FUNCTIONS_EMULATOR'];
      else process.env['FUNCTIONS_EMULATOR'] = was;
    }
  });
  it('an unsigned token passes the same iss, aud and exp checks', async () => {
    const m = none();
    deepStrictEqual(await emu.verify(m.idToken, WEB, NOW), m.payload);
    await refusedWith(emu.verify(none({ iss: 'https://evil.example' }).idToken, WEB, NOW), 'TOKEN_INVALID', 'iss');
    await refusedWith(emu.verify(none({ aud: 'other' }).idToken, WEB, NOW), 'TOKEN_INVALID', 'client');
    await refusedWith(emu.verify(none({ exp: nowS - 1 }).idToken, WEB, NOW), 'TOKEN_INVALID', 'exp');
    await refusedWith(emu.verify(none({ exp: undefined }).idToken, WEB, NOW), 'TOKEN_INVALID', 'exp');
  });
  it('a signed token still goes to the real check', async () => {
    ok(await emu.verify(mint().idToken, WEB, NOW));
    await refusedWith(emu.verify(mint({ key: OTHER.priv }).idToken, WEB, NOW), 'TOKEN_INVALID', 'sig');
  });
  it('the plain verifier never takes an unsigned token', async () => {
    await refusedWith(rsa.verify(none().idToken, WEB, NOW), 'TOKEN_INVALID', 'alg');
  });
});

