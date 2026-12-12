import { deepStrictEqual, ok, strictEqual } from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { check, entries, notes } from '../scripts/check-release.mjs';

const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function repo({ api = { min: 1, max: 1 }, apiVersion = null, version = '1.0.0', date = '2027-01-05', apiLine = 'api 1 (serves 1–1)', row = 'Works with app ≥ 2.0.0 (API 1).' } = {}) {
  const d = mkdtempSync(join(tmpdir(), 'rl-'));
  dirs.push(d);
  mkdirSync(join(d, 'functions'), { recursive: true });
  writeFileSync(join(d, 'functions', 'api.json'), JSON.stringify({ ...api, ...(apiVersion === false ? {} : { version: apiVersion ?? version }) }));
  writeFileSync(join(d, 'README.md'), `# Library\n\n${row}\n`);
  writeFileSync(join(d, 'CHANGELOG.md'), `# Changelog\n\n## [${version}] - ${date}\n${apiLine} · app ≥ 2.0.0\n### Added\n- x\n\n## [0.9.0] - 2026-01-01\napi 1 (serves 1–1)\n`);
  return d;
}

describe('check-release', () => {
  it('passes for a consistent repo, with and without a tag', () => {
    const d = repo();
    deepStrictEqual(check(d), []);
    deepStrictEqual(check(d, { tag: 'v1.0.0', skipMain: true }), []);
  });

  it('flags api.json, README and CHANGELOG disagreements', () => {
    ok(check(repo({ api: { min: 1, max: 2 } })).length >= 2);
    ok(check(repo({ row: 'Works with app ≥ 2.0.0 (API 2).' })).some((e) => e.includes('README line')));
    ok(check(repo({ apiLine: 'api 2 (serves 1–2)' })).some((e) => e.includes('CHANGELOG api line')));
    ok(check(repo({ row: 'Nothing here.' })).some((e) => e.includes('no "Works with app')));
  });

  it('flags an api.json version that is not the top CHANGELOG version', () => {
    ok(check(repo({ apiVersion: '0.9.0' })).some((e) => e.includes('api.json version is "0.9.0"')));
    ok(check(repo({ apiVersion: false })).some((e) => e.includes('api.json version')));
    ok(check(repo({ version: '1.1.0', apiVersion: '1.0.0' })).some((e) => e.includes('[1.1.0]')));
    deepStrictEqual(check(repo({ version: '1.1.0', apiVersion: '1.1.0' })), []);
  });

  it('flags tag problems', () => {
    const d = repo();
    ok(check(d, { tag: 'v1.0', skipMain: true }).some((e) => e.includes('not vMAJOR')));
    ok(check(d, { tag: 'v1.0.1', skipMain: true }).some((e) => e.includes('CHANGELOG top entry is [1.0.0]')));
    ok(check(repo({ date: 'Unreleased' }), { tag: 'v1.0.0', skipMain: true }).some((e) => e.includes('Unreleased')));
    ok(check(d, { tag: 'v1.0.0' }).some((e) => e.includes('not on origin/main')));
  });

  it('takes a release candidate from the section of its version, released or not', () => {
    const d = repo({ date: 'Unreleased' });
    deepStrictEqual(check(d, { tag: 'v1.0.0-rc.1', skipMain: true }), []);
    ok(notes(d, 'v1.0.0-rc.1').startsWith('api 1 (serves 1–1)'));
    ok(check(d, { tag: 'v1.1.0-rc.1', skipMain: true }).some((e) => e.includes('expected [1.1.0]')));
    ok(check(d, { tag: 'v1.0.0-rc.1' }).some((e) => e.includes('not on origin/main')));
  });

  it('extracts release notes of one entry', () => {
    const d = repo();
    strictEqual(entries('# t\n\n## [1.0.0] - x\nb\n')[0].version, '1.0.0');
    ok(notes(d, 'v1.0.0').startsWith('api 1 (serves 1–1)'));
    ok(!notes(d, 'v1.0.0').includes('0.9.0'));
  });
});
