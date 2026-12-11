#!/usr/bin/env node
// Writes functions/.secret.local with the published TEST secrets, so the Functions emulator never asks Secret Manager.
// It never overwrites a file it did not write. The file is ignored by git and by `firebase deploy`.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(import.meta.url), '..', '..', '..');
const target = join(root, 'functions', '.secret.local');
const OWN = '# TEST ONLY: published keys from';
const MARK = '# TEST ONLY: published keys from dev/vectors/keys/v1/secrets.json. Written by scripts/test-secrets.mjs.';

const s = JSON.parse(readFileSync(join(root, 'dev', 'vectors', 'keys', 'v1', 'secrets.json'), 'utf8'));
const text = `${MARK}\nRL_KEK=${s.kekPayloadV1}\nRL_UID_KEY=${s.uidPayload}\n`;

if (existsSync(target) && !readFileSync(target, 'utf8').startsWith(OWN)) {
  console.error('test-secrets: functions/.secret.local exists and is not a test file. Move it away; the emulator tests need the test secrets.');
  process.exit(1);
}
writeFileSync(target, text);
console.log('test-secrets: wrote functions/.secret.local (TEST keys)');
