// Checks a Google ID token (D38 §2). The certificates come from a CertSource, so tests use local RSA keys.
// Nothing here logs, and no message of the library is kept: a failure becomes an ApiError with a one word reason.
import { OAuth2Client } from 'google-auth-library';
import { ApiError } from '../errors.ts';

/** key id -> PEM certificate or public key */
export type Certs = Record<string, string>;

export interface CertSource {
  get(): Promise<Certs>;
}

export type Claims = Record<string, unknown>;

export interface GoogleVerifier {
  /** The `alg` values of the token header this verifier can check. */
  readonly algs: readonly string[];
  /** Signature, `iss`, `aud` and `exp`. Returns the verified payload. The caller judges azp, nonce, iat and sub. */
  verify(idToken: string, audience: string, nowMs: number): Promise<Claims>;
}

export const ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

function part(s: string): Record<string, unknown> | undefined {
  try {
    const x: unknown = JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));
    return isObject(x) ? x : undefined;
  } catch {
    return undefined;
  }
}

/** Header and payload as the sender wrote them. Not checked in any way. */
export function peek(idToken: string): { header: Record<string, unknown>; payload: Claims } | undefined {
  const parts = idToken.split('.');
  if (parts.length !== 3) return undefined;
  const header = part(parts[0]!);
  const payload = part(parts[1]!);
  return header && payload ? { header, payload } : undefined;
}

/** `iss`, `aud` and `exp` of a payload. */
function checkClaims(p: Claims, audience: string, nowMs: number): void {
  if (typeof p['iss'] !== 'string' || !ISSUERS.includes(p['iss'])) throw new ApiError('TOKEN_INVALID', undefined, 'iss');
  if (p['aud'] !== audience) throw new ApiError('TOKEN_INVALID', undefined, 'client');
  if (typeof p['exp'] !== 'number' || !(p['exp'] * 1000 > nowMs)) throw new ApiError('TOKEN_INVALID', undefined, 'exp');
}

/** Why the library said no, judged from what the token claims. The library's own message is never read. */
function whyNot(idToken: string, audience: string, nowMs: number): string {
  const p = peek(idToken)?.payload;
  if (!p) return 'sig';
  try {
    checkClaims(p, audience, nowMs);
  } catch (e) {
    if (e instanceof ApiError && e.reason) return e.reason;
  }
  // The library allows five minutes of clock skew and refuses a token issued later than that.
  if (typeof p['iat'] === 'number' && p['iat'] > nowMs / 1000 + 300) return 'iat';
  return 'sig';
}

export class RsaGoogleVerifier implements GoogleVerifier {
  readonly algs = ['RS256'] as const;
  readonly #certs: CertSource;
  readonly #client = new OAuth2Client();

  constructor(certs: CertSource) {
    this.#certs = certs;
  }

  async verify(idToken: string, audience: string, nowMs: number): Promise<Claims> {
    if (peek(idToken)?.header['alg'] !== 'RS256') throw new ApiError('TOKEN_INVALID', undefined, 'alg');
    let certs: Certs;
    try {
      certs = await this.#certs.get();
    } catch {
      throw new ApiError('UNAVAILABLE', undefined, 'certs');
    }
    let payload: unknown;
    try {
      payload = (await this.#client.verifySignedJwtWithCertsAsync(idToken, certs, audience, ISSUERS)).getPayload();
    } catch {
      throw new ApiError('TOKEN_INVALID', undefined, whyNot(idToken, audience, nowMs));
    }
    if (!isObject(payload)) throw new ApiError('TOKEN_INVALID', undefined, 'sig');
    checkClaims(payload, audience, nowMs);
    return payload;
  }
}

/** Google's published certificates, kept for a while. */
export class GoogleCerts implements CertSource {
  static readonly KEEP_MS = 30 * 60_000;
  readonly #client = new OAuth2Client();
  #kept: { certs: Certs; until: number } | undefined;
  #fetching: Promise<Certs> | undefined;

  get(): Promise<Certs> {
    if (this.#kept && this.#kept.until > Date.now()) return Promise.resolve(this.#kept.certs);
    this.#fetching ??= (async () => {
      try {
        const certs = (await this.#client.getFederatedSignonCertsAsync()).certs as Certs;
        this.#kept = { certs, until: Date.now() + GoogleCerts.KEEP_MS };
        return certs;
      } finally {
        this.#fetching = undefined;
      }
    })();
    return this.#fetching;
  }
}

/** Only the Functions emulator on a demo project may accept a token without a signature. */
export const unsignedAllowed = (env: Record<string, string | undefined>, projectId: string): boolean =>
  env['FUNCTIONS_EMULATOR'] === 'true' && projectId.startsWith('demo-');

/** Accepts `alg: none` tokens as well, and judges them by the same claim checks. Refuses to exist anywhere else. */
export class EmulatorGoogleVerifier implements GoogleVerifier {
  readonly algs = ['RS256', 'none'] as const;
  readonly #real: GoogleVerifier;

  constructor(real: GoogleVerifier, env: Record<string, string | undefined>, projectId: string) {
    if (!unsignedAllowed(env, projectId)) throw new Error('unsigned tokens are only for the emulator');
    this.#real = real;
  }

  async verify(idToken: string, audience: string, nowMs: number): Promise<Claims> {
    const seen = peek(idToken);
    if (seen?.header['alg'] !== 'none') return this.#real.verify(idToken, audience, nowMs);
    checkClaims(seen.payload, audience, nowMs);
    return seen.payload;
  }
}

export function createVerifier(certs: CertSource, env: Record<string, string | undefined>, projectId: string): GoogleVerifier {
  const real = new RsaGoogleVerifier(certs);
  return unsignedAllowed(env, projectId) ? new EmulatorGoogleVerifier(real, env, projectId) : real;
}
