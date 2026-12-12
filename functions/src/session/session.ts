// Op session (D38 §2.4): a Google ID token in, a Firebase custom token for a pseudonymous uid out. No sign-in needed.
// The checks run cheapest first. Nothing of the token, `sub`, salt or nonce goes to the log.
import { ApiError } from '../errors.ts';
import type { Handler } from '../routes/types.ts';
import { peek } from './google.ts';
import { isSalt, nonceFor, sameNonce } from './nonce.ts';

const TOKEN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/;
const MIN_TOKEN = 100;
const MAX_TOKEN = 3500;
const MAX_AGE_S = 300;
const MAX_AHEAD_S = 60;

export const session: Handler = async ({ deps, body }) => {
  const idToken = body['idToken'];
  const salt = body['salt'];
  if (typeof idToken !== 'string' || idToken.length < MIN_TOKEN || idToken.length > MAX_TOKEN || !TOKEN.test(idToken) || !isSalt(salt)) {
    throw new ApiError('BAD_REQUEST', undefined, 'shape');
  }
  const nowMs = deps.now().getTime();
  if (!deps.limits.calls.take(nowMs)) throw new ApiError('BUSY', undefined, 'rate');

  await deps.uidKey.ready();
  const clients = deps.clients();
  if (!clients || !deps.projectId) throw new ApiError('NOT_CONFIGURED', undefined, 'client');
  const isAndroid = (x: unknown): boolean => typeof x === 'string' && clients.android.includes(x);

  // What the sender wrote, before anything is verified.
  const seen = peek(idToken);
  if (!seen) throw new ApiError('TOKEN_INVALID', undefined, 'shape');
  const alg = seen.header['alg'];
  if (typeof alg !== 'string' || !deps.google.algs.includes(alg)) throw new ApiError('TOKEN_INVALID', undefined, 'alg');
  if (seen.payload['aud'] !== clients.web || !isAndroid(seen.payload['azp'])) throw new ApiError('WRONG_CLIENT', undefined, 'client');

  const claims = await deps.google.verify(idToken, clients.web, nowMs);

  // From here on only the verified payload counts.
  if (!isAndroid(claims['azp'])) throw new ApiError('WRONG_CLIENT', undefined, 'client');
  if (!sameNonce(nonceFor(deps.projectId, salt), claims['nonce'])) throw new ApiError('TOKEN_INVALID', undefined, 'nonce');
  const iat = claims['iat'];
  if (typeof iat !== 'number' || !Number.isFinite(iat)) throw new ApiError('TOKEN_INVALID', undefined, 'iat');
  const nowS = nowMs / 1000;
  if (iat < nowS - MAX_AGE_S || iat > nowS + MAX_AHEAD_S) throw new ApiError('TOKEN_STALE', undefined, 'iat');
  const sub = claims['sub'];
  if (typeof sub !== 'string' || sub.length < 1 || sub.length > 255) throw new ApiError('TOKEN_INVALID', undefined, 'sub');

  const uid = deps.uidKey.uidOf(sub);
  if (!deps.limits.perUid.hit(uid, nowMs)) throw new ApiError('BUSY', undefined, 'rate');
  const token = await deps.signer.customToken(uid);
  return { body: { token, uid }, actor: uid };
};
