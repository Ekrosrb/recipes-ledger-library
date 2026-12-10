import { deepStrictEqual, ok, strictEqual } from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { check, entries, notes } from '../scripts/dev/check-release.mjs';

const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function repo({ api = { min: 1, max: 1 }, version = '1.0.0', date = '2027-01-05', apiLine = 'api 1 (serves 1–1)', row = '| v1.x | 1–1 | ≥ 2.0.0 |' } = {}) {
  const d = mkdtempSync(join(tmpdir(), 'rl-'));
  dirs.push(d);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'api.json'), JSON.stringify(api));
  writeFileSync(join(d, 'package.json'), JSON.stringify({ version }));
  writeFileSync(join(d, 'README.md'), `| Infra | api |\n|---|---|\n${row}\n`);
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
    ok(check(repo({ row: '| v1.x | 2 | x |' })).some((e) => e.includes('README row')));
    ok(check(repo({ apiLine: 'api 2 (serves 1–2)' })).some((e) => e.includes('CHANGELOG api line')));
    ok(check(repo({ row: '| v0.x | 1 | x |' })).some((e) => e.includes('no row')));
  });

  it('flags tag problems', () => {
    const d = repo();
    ok(check(d, { tag: 'v1.0', skipMain: true }).some((e) => e.includes('not vMAJOR')));
    ok(check(d, { tag: 'v1.0.1', skipMain: true }).some((e) => e.includes('package.json')));
    ok(check(repo({ date: 'Unreleased' }), { tag: 'v1.0.0', skipMain: true }).some((e) => e.includes('Unreleased')));
    ok(check(d, { tag: 'v1.0.0' }).some((e) => e.includes('not on origin/main')));
  });

  it('extracts release notes of one entry', () => {
    const d = repo();
    strictEqual(entries('# t\n\n## [1.0.0] - x\nb\n')[0].version, '1.0.0');
    ok(notes(d, 'v1.0.0').startsWith('api 1 (serves 1–1)'));
    ok(!notes(d, 'v1.0.0').includes('0.9.0'));
  });
});
