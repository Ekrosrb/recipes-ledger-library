// Who is calling: the callable framework has already checked the ID token (signature, project, expiry).
// Here: it must be a custom-token user with a valid uid. No revocation check.
import { isUid } from './codes.ts';
import { ApiError } from './errors.ts';

export interface Caller {
  uid: string;
  provider: string;
}

export function userOf(auth: Caller | undefined): string {
  if (!auth || auth.provider !== 'custom' || !isUid(auth.uid)) throw new ApiError('UNAUTHENTICATED');
  return auth.uid;
}
