// Command line helper for the setup, backup and restore scripts (D35 §10): stdin in, stdout out.
// It prints no secret except as the answer to the command that asked for it, and never puts input in an error.
//
//   new-secrets      -> {"uid": "uid1:...", "kek": "kek1:1:..."}
//   fp               <- {"uid"?, "kek"?}   -> {"uidKeyFp"?, "kekFp"?}
//   backup-encode    <- {"uid", "kek"}     -> RLB1-...
//   backup-decode    <- RLB1-...           -> {"uid", "kek"}
//   check-wraps      <- {"kek", "wraps": [{"lib", "gen", "kekVersion", "w": base64}]}
//                    -> {"ok": n, "failed": n, "reasons": {reason: n}}
//
// Exit codes: 0 ok, 1 usage, 3 a secret or the backup string is malformed (reason on stderr), 4 check-wraps found a bad wrap.
import { pathToFileURL } from 'node:url';
import {
  decodeBackup,
  encodeBackup,
  formatKekRing,
  formatUidKey,
  kekFp,
  newSecrets,
  parseKekRing,
  parseUidKey,
  SecretError,
  uidKeyFp,
} from './secrets.ts';
import { unwrapKey, UnwrapError } from './wrap.ts';

export interface ToolResult {
  code: number;
  stdout: string;
  stderr: string;
}

const COMMANDS = ['new-secrets', 'fp', 'backup-encode', 'backup-decode', 'check-wraps'];

class UsageError extends Error {}

function obj(stdin: string): Record<string, unknown> {
  let v: unknown;
  try {
    v = JSON.parse(stdin);
  } catch {
    throw new UsageError('stdin is not JSON');
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new UsageError('stdin is not a JSON object');
  return v as Record<string, unknown>;
}

const str = (o: Record<string, unknown>, k: string): string => {
  const v = o[k];
  if (typeof v !== 'string') throw new UsageError(`missing "${k}"`);
  return v;
};

export function run(command: string | undefined, stdin: string): ToolResult {
  try {
    switch (command) {
      case 'new-secrets':
        return ok(JSON.stringify(newSecrets()));
      case 'fp': {
        const o = obj(stdin);
        if (o['uid'] === undefined && o['kek'] === undefined) throw new UsageError('give "uid" or "kek"');
        return ok(
          JSON.stringify({
            ...(o['uid'] !== undefined ? { uidKeyFp: uidKeyFp(parseUidKey(str(o, 'uid'))) } : {}),
            ...(o['kek'] !== undefined ? { kekFp: kekFp(parseKekRing(str(o, 'kek'))[0]!) } : {}),
          }),
        );
      }
      case 'backup-encode': {
        const o = obj(stdin);
        return ok(encodeBackup({ uidKey: parseUidKey(str(o, 'uid')), keks: parseKekRing(str(o, 'kek')) }));
      }
      case 'backup-decode': {
        const s = decodeBackup(stdin);
        return ok(JSON.stringify({ uid: formatUidKey(s.uidKey), kek: formatKekRing(s.keks) }));
      }
      case 'check-wraps':
        return checkWraps(obj(stdin));
      default:
        throw new UsageError(`commands: ${COMMANDS.join(', ')}`);
    }
  } catch (e) {
    if (e instanceof SecretError) return { code: 3, stdout: '', stderr: `malformed: ${e.reason}\n` };
    if (e instanceof UsageError) return { code: 1, stdout: '', stderr: `usage: ${e.message}\n` };
    return { code: 1, stdout: '', stderr: 'failed\n' };
  }
}

const ok = (out: string): ToolResult => ({ code: 0, stdout: out + '\n', stderr: '' });

function checkWraps(o: Record<string, unknown>): ToolResult {
  const ring = parseKekRing(str(o, 'kek'));
  const wraps = o['wraps'];
  if (!Array.isArray(wraps)) throw new UsageError('missing "wraps"');
  let good = 0;
  let failed = 0;
  const reasons: Record<string, number> = {};
  for (const x of wraps as Array<Record<string, unknown>>) {
    try {
      const w = typeof x['w'] === 'string' ? Buffer.from(x['w'], 'base64') : undefined;
      const key = unwrapKey(ring, String(x['lib']), Number(x['gen']), { w, kekVersion: x['kekVersion'] });
      key.fill(0);
      good++;
    } catch (e) {
      failed++;
      const r = e instanceof UnwrapError ? e.reason : 'malformed';
      reasons[r] = (reasons[r] ?? 0) + 1;
    }
  }
  return { code: failed > 0 ? 4 : 0, stdout: JSON.stringify({ ok: good, failed, reasons }) + '\n', stderr: '' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const command = process.argv[2];
  const chunks: Buffer[] = [];
  const read = command === 'new-secrets' ? Promise.resolve() : (async () => { for await (const c of process.stdin) chunks.push(c as Buffer); })();
  await read;
  const r = run(command, Buffer.concat(chunks).toString('utf8'));
  process.stdout.write(r.stdout);
  process.stderr.write(r.stderr);
  process.exitCode = r.code;
}
