#!/usr/bin/env node
// Release consistency checks.
//   check-release.mjs                    functions/api.json (api range and version) = README "Works with app" line = CHANGELOG top entry
//   check-release.mjs --tag vX.Y.Z       + tag format, CHANGELOG section, tag on main
//                                        (--skip-main: skip the "on main" check, for local runs)
//                                        vX.Y.Z-rc.N uses the section of X.Y.Z, which may still be Unreleased
//   check-release.mjs --notes vX.Y.Z     print the CHANGELOG section of the tag (release notes)
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const TAG = /^v(\d+)\.(\d+)\.(\d+)(-rc\.\d+)?$/;
const RC = /-rc\.\d+$/;
const versionOf = (tag) => tag.slice(1).replace(RC, '');
const read = (root, f) => readFileSync(join(root, f), 'utf8').replace(/\r\n/g, '\n');
const range = (s) => {
  const m = /^(\d+)(?:\s*[–-]\s*(\d+))?/.exec(s.trim());
  return m ? { min: +m[1], max: +(m[2] ?? m[1]) } : null;
};

// [{ version, date, body }] in file order, top first
export function entries(changelog) {
  const parts = changelog.split(/^## \[/m).slice(1);
  return parts.map((p) => {
    const [head, ...rest] = p.split('\n');
    const m = /^([^\]]+)\](?: - (.*))?$/.exec(head.trim());
    return { version: m?.[1], date: m?.[2], body: rest.join('\n').trim() };
  });
}

export function check(root, { tag, skipMain = false } = {}) {
  const errors = [];
  const api = JSON.parse(read(root, 'functions/api.json'));
  const top = entries(read(root, 'CHANGELOG.md'))[0];
  const version = tag ? versionOf(tag) : top?.version;

  const m = /^api (\d+) \(serves (\d+)[–-](\d+)\)/m.exec(top?.body ?? '');
  if (!m) errors.push('CHANGELOG top entry has no "api N (serves A–B)" line');
  else if (+m[2] !== api.min || +m[3] !== api.max || +m[1] !== api.max) {
    errors.push(`CHANGELOG api line (${m[0]}) differs from api.json ${JSON.stringify(api)}`);
  }

  if (api.version !== top?.version) errors.push(`api.json version is ${JSON.stringify(api.version)}, CHANGELOG top entry is [${top?.version}]`);

  const line = read(root, 'README.md').split('\n').find((l) => l.includes('Works with app'));
  const served = line && /\(API (\d+(?:\s*[–-]\s*\d+)?)\)/.exec(line);
  const apis = served && range(served[1]);
  if (!line) errors.push('README has no "Works with app ≥ X (API N)" line');
  else if (!apis || apis.min !== api.min || apis.max !== api.max) {
    errors.push(`README line says ${served ? `API ${served[1]}` : 'no API'}, api.json is ${api.min}–${api.max}`);
  }

  if (!tag) return errors;
  if (!TAG.test(tag)) errors.push(`tag "${tag}" is not vMAJOR.MINOR.PATCH[-rc.N]`);
  if (top?.version !== version) errors.push(`CHANGELOG top entry is [${top?.version}], expected [${version}]`);
  if (top?.date === 'Unreleased' && !RC.test(tag)) errors.push('CHANGELOG top entry is still marked Unreleased');
  if (!skipMain) {
    try {
      execFileSync('git', ['merge-base', '--is-ancestor', tag, 'origin/main'], { cwd: root, stdio: 'pipe' });
    } catch {
      errors.push(`tag ${tag} is not on origin/main`);
    }
  }
  return errors;
}

export function notes(root, tag) {
  const e = entries(read(root, 'CHANGELOG.md')).find((x) => x.version === versionOf(tag));
  if (!e) throw new Error(`CHANGELOG has no section [${versionOf(tag)}]`);
  return e.body + '\n';
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(fileURLToPath(import.meta.url), '..', '..', '..');
  const args = process.argv.slice(2);
  const val = (flag) => args[args.indexOf(flag) + 1];
  try {
    if (args.includes('--notes')) {
      process.stdout.write(notes(root, val('--notes')));
    } else {
      const errors = check(root, { tag: args.includes('--tag') ? val('--tag') : undefined, skipMain: args.includes('--skip-main') });
      if (errors.length) {
        console.error(errors.map((e) => `check-release: ${e}`).join('\n'));
        process.exit(1);
      }
      console.log('check-release: ok');
    }
  } catch (e) {
    console.error(`check-release: ${e.message}`);
    process.exit(1);
  }
}
