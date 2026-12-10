#!/usr/bin/env node
// Seeds the Firestore emulator for a manual run (npm run emulators). Emulator only: it refuses any project that
// is not demo-* and any host that is not this computer.
//
//   node scripts/dev/seed.mjs creator-code [--project demo-rl] [--days 7]
//
// Prints a creator code. Paste it in the app where it asks for one; the first "create library" with it works once.
import { randomInt } from 'node:crypto';
import { codeHash } from '../../functions/src/codes.ts';

const args = process.argv.slice(2);
const command = args[0];
const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const die = (msg) => {
  console.error(`seed: ${msg}`);
  process.exit(1);
};

if (command !== 'creator-code') die('usage: seed.mjs creator-code [--project demo-rl] [--days 7]');

const project = opt('--project', 'demo-rl');
if (!/^demo-[a-z0-9-]+$/.test(project)) die(`project "${project}" is not a demo-* project. This script only talks to the emulator.`);

const host = process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080';
if (!/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(host)) die(`FIRESTORE_EMULATOR_HOST "${host}" is not on this computer.`);

const days = Number(opt('--days', '7'));
if (!(days > 0 && days <= 365)) die('--days must be between 1 and 365');

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
const code = Array.from({ length: 26 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
const now = Date.now();

// Same document as the function tests write: creatorCodes/{codeHash} {expiresAt, createdAt}.
const url = `http://${host}/v1/projects/${project}/databases/(default)/documents/creatorCodes/${codeHash(code)}`;
let res;
try {
  res = await fetch(url, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', authorization: 'Bearer owner' },
    body: JSON.stringify({
      fields: {
        expiresAt: { timestampValue: new Date(now + days * 86_400_000).toISOString() },
        createdAt: { timestampValue: new Date(now).toISOString() },
      },
    }),
  });
} catch {
  die(`no emulator at ${host}. Start it with: npm run emulators`);
}
if (!res.ok) die(`the emulator answered ${res.status}`);
console.log(code);
