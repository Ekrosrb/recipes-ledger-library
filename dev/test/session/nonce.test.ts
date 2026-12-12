// The sign-in nonce and the clients: shapes only. No emulator.
import { deepStrictEqual, ok, strictEqual } from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_ANDROID_CLIENT_IDS, DEFAULT_WEB_CLIENT_ID, MAX_ANDROID_CLIENTS, parseClients,
} from '../../../functions/src/session/clients.ts';
import { isSalt, nonceFor, sameNonce } from '../../../functions/src/session/nonce.ts';
import { bytes, json, sha256 } from '../vectors/files.ts';
import { nonceOf } from './fixtures.ts';

describe('nonce', () => {
  it('is b64url(SHA-256("rl-session-v1|" + project + "|" + salt)): 43 characters', () => {
    const n = nonceFor('demo-rl', 'AAAAAAAAAAAAAAAAAAAAAA');
    strictEqual(n.length, 43);
    ok(/^[A-Za-z0-9_-]{43}$/.test(n));
    strictEqual(n, nonceOf('demo-rl', 'AAAAAAAAAAAAAAAAAAAAAA'));
  });
  it('differs by project and by salt', () => {
    const a = nonceFor('proj-a', 'AAAAAAAAAAAAAAAAAAAAAA');
    ok(a !== nonceFor('proj-b', 'AAAAAAAAAAAAAAAAAAAAAA'));
    ok(a !== nonceFor('proj-a', 'AAAAAAAAAAAAAAAAAAAAAB'));
  });
  it('salt: exactly 22 characters of base64url', () => {
    ok(isSalt('AAAAAAAAAAAAAAAAAAAAAA'));
    ok(isSalt('abcDEF012_-abcDEF012_-'));
    for (const s of ['', 'A'.repeat(21), 'A'.repeat(23), 'A'.repeat(21) + '=', 'A'.repeat(21) + '+', 'A'.repeat(21) + ' ', 1, null, undefined, ['A']]) {
      ok(!isSalt(s), String(s));
    }
  });
  it('compare: equal, different, other length, not a string', () => {
    const n = nonceFor('p', 's');
    ok(sameNonce(n, n));
    ok(!sameNonce(n, n.slice(0, 42) + (n.endsWith('A') ? 'B' : 'A')));
    ok(!sameNonce(n, n.slice(0, 42)));
    ok(!sameNonce(n, `${n}A`));
    ok(!sameNonce(n, ''));
    for (const x of [undefined, null, 5, {}, [n]]) ok(!sameNonce(n, x));
  });
});

describe('nonce vectors (session/v1/nonce.json, from the app)', () => {
  const cases = json('session/v1/nonce.json') as Array<{ name: string; projectId: string; salt: string; nonce: string }>;
  it('has cases, with unique names', () => {
    ok(cases.length >= 5);
    strictEqual(new Set(cases.map((c) => c.name)).size, cases.length);
  });
  for (const c of cases) {
    it(`${c.name}: the function makes the nonce the phone made`, () => {
      ok(isSalt(c.salt));
      strictEqual(nonceFor(c.projectId, c.salt), c.nonce);
      ok(sameNonce(nonceFor(c.projectId, c.salt), c.nonce));
    });
  }
  it('another project or another salt gives another nonce', () => {
    for (const c of cases) {
      ok(!sameNonce(nonceFor(`${c.projectId}x`, c.salt), c.nonce), c.name);
      ok(!sameNonce(nonceFor(c.projectId, 'B'.repeat(22)), c.nonce), c.name);
    }
  });
  it('is pinned in SOURCE.json once the pull script has written it there', () => {
    const pinned = json('SOURCE.json').manifests?.session;
    if (pinned !== undefined) strictEqual(pinned, sha256(bytes('session/v1/nonce.json')));
  });
});

describe('clients', () => {
  const web = DEFAULT_WEB_CLIENT_ID;
  const [a, b] = DEFAULT_ANDROID_CLIENT_IDS.split(',') as [string, string];
  it('the defaults are well formed: one web client, a release and a debug client', () => {
    deepStrictEqual(parseClients(web, DEFAULT_ANDROID_CLIENT_IDS), { web, android: [a, b] });
    ok(a !== b);
  });
  it('trims spaces', () => {
    deepStrictEqual(parseClients(` ${web} `, ` ${a} , ${b} `), { web, android: [a, b] });
  });
  it('refuses missing, empty and malformed values', () => {
    for (const w of [undefined, '', ' ', 'web', `${web}x`, 'https://accounts.google.com', '1-A.apps.googleusercontent.com']) {
      strictEqual(parseClients(w, a), undefined, String(w));
    }
    for (const x of [undefined, '', ',', `${a},`, `${a},,${b}`, `${a} ${b}`, 'android', '12-ab.apps.example.com']) {
      strictEqual(parseClients(web, x), undefined, String(x));
    }
  });
  it(`at most ${MAX_ANDROID_CLIENTS} Android clients`, () => {
    const id = (n: number): string => `${n}-abc.apps.googleusercontent.com`;
    const list = (n: number): string => Array.from({ length: n }, (_, i) => id(i + 1)).join(',');
    strictEqual(parseClients(web, list(MAX_ANDROID_CLIENTS))?.android.length, MAX_ANDROID_CLIENTS);
    strictEqual(parseClients(web, list(MAX_ANDROID_CLIENTS + 1)), undefined);
  });
});
