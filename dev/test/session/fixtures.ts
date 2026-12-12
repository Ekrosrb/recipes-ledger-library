// Shared pieces of the session tests: a local RSA key pair standing in for Google, minted tokens, and deps built from fakes.
// Every secret value a test mints is remembered, and after each test no log line or error answer may contain it.
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { afterEach } from 'node:test';
import type { Deps } from '../../../functions/src/deps.ts';
import { FirestoreConfig, type ServerConfig, type ServerDoc } from '../../../functions/src/keys/config.ts';
import { DEFAULT_ANDROID_CLIENT_IDS, DEFAULT_WEB_CLIENT_ID, parseClients } from '../../../functions/src/session/clients.ts';
import { RsaGoogleVerifier, type CertSource, type GoogleVerifier } from '../../../functions/src/session/google.ts';
import { newLimits } from '../../../functions/src/session/limiter.ts';
import { ConfiguredUidKey } from '../../../functions/src/session/uid.ts';
import { dispatch } from '../../../functions/src/ops.ts';
import { json } from '../vectors/files.ts';

export const WEB = DEFAULT_WEB_CLIENT_ID;
export const [ANDROID_RELEASE, ANDROID_DEV] = DEFAULT_ANDROID_CLIENT_IDS.split(',') as [string, string];
export const PROJECT = 'proj-test';
export const SALT = 'AAAAAAAAAAAAAAAAAAAAAA';
export const SUB = '110169484474386276334';
export const EMAIL = 'someone@example.invalid';
export const NAME = 'Sample Person';

const SECRETS = json('keys/v1/secrets.json') as { uidPayload: string; uidKeyFp: string; kekPayloadV1: string; kekFp: Record<string, string> };
export const UID_PAYLOAD: string = SECRETS.uidPayload;
export const UID_FP: string = SECRETS.uidKeyFp;
export const KEK_PAYLOAD: string = SECRETS.kekPayloadV1;
export const KEK_FP: string = SECRETS.kekFp['1']!;

// A fixed moment. The Google library judges tokens by the real clock, so tests stay within minutes of it.
export const NOW = Date.now();
export const nowS = Math.floor(NOW / 1000);

export const nonceOf = (project: string, salt: string): string =>
  createHash('sha256').update(`rl-session-v1|${project}|${salt}`, 'utf8').digest('base64url');

const pair = (): { priv: KeyObject; pem: string } => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return { priv: privateKey, pem: publicKey.export({ type: 'spki', format: 'pem' }) as string };
};
export const GOOGLE = pair();
export const OTHER = pair();
export const KID = 'test-kid-1';
export const certsOf = (...ks: Array<[string, string]>): Record<string, string> => Object.fromEntries(ks);
export const CERTS = certsOf([KID, GOOGLE.pem]);

const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');

export interface Mint {
  /** payload fields; undefined removes a field */
  claims?: Record<string, unknown>;
  header?: Record<string, unknown>;
  key?: KeyObject;
  salt?: string;
  project?: string;
}

const minted = new Set<string>();
const secret = (...xs: string[]): void => xs.forEach((x) => x.length >= 6 && minted.add(x));

/** A Google ID token as the phone would send it, with the fields Google adds. Returns the token and the salt. */
export function mint(o: Mint = {}): { idToken: string; salt: string; payload: Record<string, unknown> } {
  const salt = o.salt ?? SALT;
  const payload: Record<string, unknown> = {
    iss: 'https://accounts.google.com',
    aud: WEB,
    azp: ANDROID_RELEASE,
    sub: SUB,
    iat: nowS,
    exp: nowS + 3600,
    nonce: nonceOf(o.project ?? PROJECT, salt),
    email: EMAIL,
    email_verified: true,
    name: NAME,
    given_name: 'Sample',
    family_name: 'Person',
    picture: 'https://example.invalid/photo.png',
    ...o.claims,
  };
  for (const k of Object.keys(payload)) if (payload[k] === undefined) delete payload[k];
  const header = { alg: 'RS256', kid: KID, typ: 'JWT', ...o.header };
  const signed = `${b64(header)}.${b64(payload)}`;
  const alg = (header as { alg?: unknown }).alg;
  const sig = alg === 'none' ? '' : sign('RSA-SHA256', Buffer.from(signed), o.key ?? GOOGLE.priv).toString('base64url');
  const idToken = `${signed}.${sig}`;
  secret(idToken, ...idToken.split('.'), salt, String(payload['nonce'] ?? ''), String(payload['sub'] ?? ''), EMAIL, NAME, 'Sample');
  return { idToken, salt, payload };
}

/** The real FirestoreConfig over a stand-in for the database; `reads` counts reads of config/server. */
export class FakeConfig implements ServerConfig {
  reads = 0;
  fail: unknown;
  doc: ServerDoc;
  readonly #inner: FirestoreConfig;
  constructor(doc: ServerDoc = { uidKeyFp: UID_FP, kekFp: KEK_FP }) {
    this.doc = doc;
    const db = {
      doc: () => ({
        get: async () => {
          this.reads++;
          if (this.fail) throw this.fail;
          return { exists: true, get: (f: keyof ServerDoc) => this.doc[f] };
        },
      }),
    };
    this.#inner = new FirestoreConfig(db as never);
  }
  read(): Promise<ServerDoc> {
    return this.#inner.read();
  }
}

export const certSource = (certs: Record<string, string> = CERTS): CertSource => ({ get: async () => certs });

export interface FakeOpts {
  config?: FakeConfig;
  uidKeyText?: string | undefined;
  allowTestKeys?: boolean;
  google?: GoogleVerifier;
  projectId?: string;
  web?: string | undefined;
  android?: string | undefined;
  signer?: Deps['signer'];
  at?: number;
}

export interface Fake extends Deps {
  logs: Array<Record<string, unknown>>;
  signed: string[];
  config: FakeConfig;
  setNow(ms: number): void;
}

const all: Fake[] = [];

export function fakeDeps(o: FakeOpts = {}): Fake {
  const logs: Array<Record<string, unknown>> = [];
  const signed: string[] = [];
  const config = o.config ?? new FakeConfig();
  let at = o.at ?? NOW;
  const log = (line: Record<string, unknown>): void => void logs.push(line);
  const d = {
    db: {} as never,
    auth: { deleteUser: async () => {} },
    vault: { status: async () => ({ kek: 'ok' as const }) } as unknown as Deps['vault'],
    config,
    uidKey: new ConfiguredUidKey({
      config,
      payload: () => ('uidKeyText' in o ? o.uidKeyText : UID_PAYLOAD),
      allowTestKeys: o.allowTestKeys ?? true,
      log,
    }),
    signer: o.signer ?? {
      customToken: async (uid: string) => {
        signed.push(uid);
        return `fake-custom-token-for-${uid}`;
      },
    },
    google: o.google ?? new RsaGoogleVerifier(certSource()),
    clients: () => parseClients('web' in o ? o.web : WEB, 'android' in o ? o.android : DEFAULT_ANDROID_CLIENT_IDS),
    projectId: o.projectId ?? PROJECT,
    limits: newLimits(),
    now: () => new Date(at),
    random: () => new Uint8Array(),
    log,
    budgetMs: 1000,
    pageSize: 10,
    hook: () => {},
    logs,
    signed,
    setNow: (ms: number) => void (at = ms),
  } as unknown as Fake;
  all.push(d);
  return d;
}

export interface Answer {
  ok: boolean;
  body: unknown;
  code?: string;
  rpc?: string;
}

const answers: Answer[] = [];

export async function callOp(deps: Deps, data: unknown): Promise<Answer> {
  const out = await dispatch(deps, { data });
  const a: Answer = out.ok
    ? { ok: true, body: out.body }
    : { ok: false, body: { error: out.error.details() }, code: out.error.code, rpc: out.error.rpc };
  answers.push(a);
  return a;
}

export const session = (deps: Deps, m: ReturnType<typeof mint>, extra: Record<string, unknown> = {}): Promise<Answer> =>
  callOp(deps, { op: 'session', idToken: m.idToken, salt: m.salt, ...extra });

// After every test: nothing the test minted is in a log line or an error answer, and no line has an unexpected field.
afterEach(() => {
  const lines = all.flatMap((d) => d.logs);
  const errors = answers.filter((a) => !a.ok);
  const text = JSON.stringify([lines, errors]);
  const leaked = [...minted].filter((s) => text.includes(s));
  const fields = new Set(lines.flatMap((l) => Object.keys(l)));
  all.length = 0;
  answers.length = 0;
  if (leaked.length > 0) throw new Error(`a log line or error answer holds ${leaked.length} secret value(s)`);
  const allowed = new Set(['op', 'code', 'r', 'u', 'l', 'ms', 'event', 'reason']);
  for (const f of fields) if (!allowed.has(f)) throw new Error(`unexpected log field ${f}`);
});
