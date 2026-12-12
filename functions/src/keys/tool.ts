// Command line helper for the setup, backup and restore scripts (D35 §10): stdin in, stdout out.
// It prints no secret except as the answer to the command that asked for it, and never puts input in an error.
//
//   new-secrets      -> {"uid": "uid1:...", "kek": "kek1:1:..."}
//   new-secret uid|kek  -> one payload, plain text
//   fp               <- {"uid"?, "kek"?}   -> {"uidKeyFp"?, "kekFp"?}
//   fp uid|kek       <- one payload, plain text   -> the fingerprint, plain text
//   creator-code     -> {"code": "<26 chars a-z2-7>", "hash": "<sha-256 hex>"}
//   setup-link       <- {"p", "k", "r", "a", "c"}  -> https://ekros.org/app/recipe-ledger/j#rl1.<base64url JSON>
//   backup-encode    <- {"uid", "kek"}     -> RLB1-...
//   backup-decode    <- RLB1-...           -> {"uid", "kek"}
//   check-wraps      <- {"kek", "wraps": [{"lib", "gen", "kekVersion", "w": base64}]}
//                    -> {"ok": n, "failed": n, "reasons": {reason: n}}
//   client-ids       -> WEB_CLIENT_ID=... and ANDROID_CLIENT_IDS=... (two lines; the defaults of
//                       session/clients.ts, or RL_WEB_CLIENT_ID / RL_ANDROID_CLIENT_IDS from the environment)
//
// Exit codes: 0 ok, 1 usage, 3 a secret or the backup string is malformed (reason on stderr), 4 check-wraps found a bad wrap,
// 5 a client id given in the environment is malformed.
import { pathToFileURL } from 'node:url';
import { codeHash, newCreatorCode } from '../codes.ts';
import { DEFAULT_ANDROID_CLIENT_IDS, DEFAULT_WEB_CLIENT_ID, MAX_ANDROID_CLIENTS, parseClients } from '../session/clients.ts';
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

const COMMANDS = ['new-secrets', 'new-secret', 'fp', 'creator-code', 'setup-link', 'backup-encode', 'backup-decode', 'check-wraps', 'client-ids'];
// Commands that read nothing from stdin.
const NO_INPUT = ['new-secrets', 'new-secret', 'creator-code', 'client-ids'];

const LINK_BASE = 'https://ekros.org/app/recipe-ledger/j#rl1.';

class UsageError extends Error {}
class ClientIdError extends Error {}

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

export function run(command: string | undefined, stdin: string, arg?: string, env: NodeJS.ProcessEnv = process.env): ToolResult {
  try {
    switch (command) {
      case 'new-secrets':
        return ok(JSON.stringify(newSecrets()));
      case 'new-secret': {
        if (arg !== 'uid' && arg !== 'kek') throw new UsageError('new-secret uid|kek');
        return ok(newSecrets()[arg]);
      }
      case 'creator-code': {
        const code = newCreatorCode();
        return ok(JSON.stringify({ code, hash: codeHash(code) }));
      }
      case 'setup-link':
        return ok(setupLink(obj(stdin)));
      case 'fp': {
        if (arg === 'uid') return ok(uidKeyFp(parseUidKey(stdin)));
        if (arg === 'kek') return ok(kekFp(parseKekRing(stdin)[0]!));
        if (arg !== undefined) throw new UsageError('fp [uid|kek]');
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
      case 'client-ids':
        return clientIds(env);
      default:
        throw new UsageError(`commands: ${COMMANDS.join(', ')}`);
    }
  } catch (e) {
    if (e instanceof SecretError) return { code: 3, stdout: '', stderr: `malformed: ${e.reason}\n` };
    if (e instanceof ClientIdError) return { code: 5, stdout: '', stderr: `${e.message}\n` };
    if (e instanceof UsageError) return { code: 1, stdout: '', stderr: `usage: ${e.message}\n` };
    return { code: 1, stdout: '', stderr: 'failed\n' };
  }
}

// The QR and link the app reads. Each field is checked by shape; an error never repeats the input.
const LINK_FIELDS: Record<string, RegExp> = {
  p: /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/, // project id
  k: /^[A-Za-z0-9_-]{20,100}$/, // API key (public)
  r: /^[a-z]+-[a-z]+[0-9]+$/, // region
  a: /^[0-9]+:[0-9]+:android:[0-9a-f]+$/, // Firebase app id
  c: /^[a-z2-7]{26}$/, // creator code
};

function setupLink(o: Record<string, unknown>): string {
  const out: Record<string, string> = {};
  for (const [k, shape] of Object.entries(LINK_FIELDS)) {
    const v = o[k];
    if (typeof v !== 'string' || !shape.test(v)) throw new UsageError(`bad "${k}"`);
    out[k] = v;
  }
  return LINK_BASE + Buffer.from(JSON.stringify(out), 'utf8').toString('base64url');
}

// The accepted Google sign-in clients, as the two lines setup.sh writes into functions/.env.<project-id>.
function clientIds(env: NodeJS.ProcessEnv): ToolResult {
  const web = env['RL_WEB_CLIENT_ID'] ?? DEFAULT_WEB_CLIENT_ID;
  const android = env['RL_ANDROID_CLIENT_IDS'] ?? DEFAULT_ANDROID_CLIENT_IDS;
  const shape = '<digits>-<letters and digits>.apps.googleusercontent.com';
  if (!parseClients(web, DEFAULT_ANDROID_CLIENT_IDS)) {
    throw new ClientIdError(`RL_WEB_CLIENT_ID is not a Google client id (expected ${shape})`);
  }
  const clients = parseClients(web, android);
  if (!clients) {
    throw new ClientIdError(`RL_ANDROID_CLIENT_IDS must be 1 to ${MAX_ANDROID_CLIENTS} client ids (${shape}), separated by commas`);
  }
  return ok(`WEB_CLIENT_ID=${clients.web}\nANDROID_CLIENT_IDS=${clients.android.join(',')}`);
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
  const read = command !== undefined && NO_INPUT.includes(command) ? Promise.resolve() : (async () => { for await (const c of process.stdin) chunks.push(c as Buffer); })();
  await read;
  const r = run(command, Buffer.concat(chunks).toString('utf8'), process.argv[3]);
  process.stdout.write(r.stdout);
  process.stderr.write(r.stderr);
  process.exitCode = r.code;
}
