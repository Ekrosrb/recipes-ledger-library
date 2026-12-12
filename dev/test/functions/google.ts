// A fake Google ID token for the emulator: `alg: none`, the claims Google sets, a nonce made as the phone makes it.
// The function accepts it only in the Functions emulator on a demo project.
import { createHash } from 'node:crypto';
import { DEFAULT_ANDROID_CLIENT_IDS, DEFAULT_WEB_CLIENT_ID } from '../../../functions/src/session/clients.ts';

export const WEB = DEFAULT_WEB_CLIENT_ID;
export const [RELEASE_CLIENT, DEV_CLIENT] = DEFAULT_ANDROID_CLIENT_IDS.split(',') as [string, string];
export const SALT = 'AAAAAAAAAAAAAAAAAAAAAA';
export const nonceFor = (project: string, salt: string): string =>
  createHash('sha256').update(`rl-session-v1|${project}|${salt}`, 'utf8').digest('base64url');

const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');

export interface FakeGoogle {
  sub?: string;
  project?: string;
  salt?: string;
  claims?: Record<string, unknown>;
}

export function googleToken(o: FakeGoogle = {}): { idToken: string; salt: string } {
  const salt = o.salt ?? SALT;
  const iat = Math.floor(Date.now() / 1000);
  const payload: Record<string, unknown> = {
    iss: 'https://accounts.google.com',
    aud: WEB,
    azp: DEV_CLIENT,
    sub: o.sub ?? 'dev-0123456789abcdef',
    iat,
    exp: iat + 3600,
    nonce: nonceFor(o.project ?? 'demo-rl', salt),
    email: 'someone@example.invalid',
    name: 'Sample Person',
    ...o.claims,
  };
  for (const k of Object.keys(payload)) if (payload[k] === undefined) delete payload[k];
  return { idToken: `${b64({ alg: 'none', typ: 'JWT' })}.${b64(payload)}.`, salt };
}
