// What a route handler gets and returns.
import { isId26, isRole, isUid, type Role } from '../codes.ts';
import type { Deps } from '../deps.ts';
import { ApiError } from '../errors.ts';

export interface Ctx {
  deps: Deps;
  uid: string;
  body: Record<string, unknown>;
  /** Wall-clock time (ms) after which a delete answers {more: true}. */
  deadline: number;
}

export interface Result {
  body: unknown;
  /** The uid to tag the log line with, for an op that works out the caller itself. */
  actor?: string;
}

export type Handler = (ctx: Ctx) => Promise<Result>;

export function id26(body: Record<string, unknown>, key: string): string {
  const v = body[key];
  if (!isId26(v)) throw new ApiError('BAD_REQUEST');
  return v;
}

export function uidField(body: Record<string, unknown>, key: string): string {
  const v = body[key];
  if (!isUid(v)) throw new ApiError('BAD_REQUEST');
  return v;
}

export function roleField(body: Record<string, unknown>, key: string): Role {
  const v = body[key];
  if (!isRole(v)) throw new ApiError('BAD_REQUEST');
  return v;
}
