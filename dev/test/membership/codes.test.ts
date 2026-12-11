// codeHash and the id checks (spec §4). No emulator.
import { strictEqual, ok } from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { codeHash, isId26, isRole, isUid } from '../../../functions/src/codes.ts';

const CODE = 'q2mxk7q2mxk7q2mxk7q2mxk7q2';

describe('codeHash', () => {
  it('is hex SHA-256 of the UTF-8 text', () => {
    strictEqual(codeHash(CODE), createHash('sha256').update(CODE).digest('hex'));
    strictEqual(codeHash(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    strictEqual(codeHash('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
  it('ignores case and surrounding space', () => {
    strictEqual(codeHash(`  ${CODE.toUpperCase()}\n`), codeHash(CODE));
  });
  it('does not ignore space inside', () => {
    ok(codeHash('ab cd') !== codeHash('abcd'));
  });
  it('lowercases non-ASCII too (UTF-8 after lowercase)', () => {
    strictEqual(codeHash('ÄÖ'), createHash('sha256').update('äö', 'utf8').digest('hex'));
  });
  it('64 lowercase hex characters', () => ok(/^[0-9a-f]{64}$/.test(codeHash('x'))));
});

describe('shape checks', () => {
  it('ids are 26 characters of a-z and 2-7', () => {
    ok(isId26(CODE));
    for (const bad of ['', CODE.slice(1), CODE + 'a', CODE.toUpperCase(), CODE.replace('q', '1'), CODE.replace('q', '8'), 5, null, undefined]) ok(!isId26(bad));
  });
  it('roles', () => {
    for (const r of ['admin', 'editor', 'viewer']) ok(isRole(r));
    for (const r of ['owner', 'Admin', '', 1, undefined]) ok(!isRole(r));
  });
  it('uids are 1-128 characters without a slash', () => {
    ok(isUid('a'));
    ok(isUid('x'.repeat(128)));
    for (const u of ['', 'x'.repeat(129), 'a/b', 3, null]) ok(!isUid(u));
  });
});
