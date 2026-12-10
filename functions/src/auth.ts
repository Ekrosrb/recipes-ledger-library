// Who is calling (spec §2.1): a Firebase ID token of a custom-token user. No revocation check.
import { isUid } from './codes.ts';
import type { Deps } from './deps.ts';
import { ApiError } from './errors.ts';

export async function userOf(deps: Deps, authorization: string | undefined): Promise<string> {
  const m = /^Bearer (\S+)$/.exec(authorization ?? '');
  if (!m) throw new ApiError('UNAUTHENTICATED');
  let who: { uid: string; provider: string };
  try {
    who = await deps.auth.verify(m[1]!);
  } catch {
    throw new ApiError('UNAUTHENTICATED');
  }
  if (who.provider !== 'custom' || !isUid(who.uid)) throw new ApiError('UNAUTHENTICATED');
  return who.uid;
}
