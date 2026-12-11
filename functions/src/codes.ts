// Shape checks for ids, secrets and codes (spec §4), and the hash used for secrets and creator codes.
import { createHash, randomBytes } from 'node:crypto';

export const ROLES = ['admin', 'editor', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

const ID26 = /^[a-z2-7]{26}$/;

export const isId26 = (x: unknown): x is string => typeof x === 'string' && ID26.test(x);
export const isRole = (x: unknown): x is Role => typeof x === 'string' && (ROLES as readonly string[]).includes(x);
// A uid is opaque: 1-128 characters, no "/" (it becomes a document id).
export const isUid = (x: unknown): x is string => typeof x === 'string' && x.length >= 1 && x.length <= 128 && !x.includes('/');

// hex(SHA-256(UTF-8(s))) after trim and lowercase, so a code typed by hand still matches.
export const codeHash = (s: string): string => createHash('sha256').update(s.trim().toLowerCase(), 'utf8').digest('hex');

// A creator code for setup: 26 characters of a-z2-7. 32 letters, so one random byte gives one character without bias.
export const newCreatorCode = (random: (n: number) => Uint8Array = randomBytes): string =>
  Array.from(random(26), (b) => 'abcdefghijklmnopqrstuvwxyz234567'[b & 31]).join('');
