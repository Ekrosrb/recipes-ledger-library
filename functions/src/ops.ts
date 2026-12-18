// The op table of the callable `rl`: request data `{op, ...}`, JSON in, JSON out (D36 §2.4).
// Framework neutral. index.ts turns a CallableRequest into a CallReq and an error into an HttpsError.
import { userOf, type Caller } from './auth.ts';
import { isId26 } from './codes.ts';
import type { Deps } from './deps.ts';
import { ApiError, toApiError } from './errors.ts';
import { join } from './routes/join.ts';
import { create, remove as deleteLibrary } from './routes/libraries.ts';
import { meDelete, mine } from './routes/me.ts';
import { keys } from './routes/keys.ts';
import { remove as removeMember, role } from './routes/members.ts';
import type { Handler } from './routes/types.ts';
import { health } from './session/health.ts';
import { session } from './session/session.ts';

export interface CallReq {
  /** request.data, as the client sent it */
  data: unknown;
  /** request.auth, reduced to what we check */
  auth?: Caller | undefined;
}

export type CallOut = { ok: true; body: unknown } | { ok: false; error: ApiError };

interface Op {
  auth: 'none' | 'user';
  handler: Handler;
}

// Only health and session work without a sign-in: session is how a person gets one.
export const OPS: Record<string, Op> = {
  create: { auth: 'user', handler: create },
  join: { auth: 'user', handler: join },
  role: { auth: 'user', handler: role },
  remove: { auth: 'user', handler: removeMember },
  meDelete: { auth: 'user', handler: meDelete },
  deleteLibrary: { auth: 'user', handler: deleteLibrary },
  keys: { auth: 'user', handler: keys },
  mine: { auth: 'user', handler: mine },
  session: { auth: 'none', handler: session },
  health: { auth: 'none', handler: health },
};

export const MAX_DATA_BYTES = 4096;

function parseData(data: unknown): Record<string, unknown> {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new ApiError('BAD_REQUEST');
  if (Buffer.byteLength(JSON.stringify(data)) > MAX_DATA_BYTES) throw new ApiError('BAD_REQUEST');
  return data as Record<string, unknown>;
}

export async function dispatch(deps: Deps, req: CallReq): Promise<CallOut> {
  const started = deps.now().getTime();
  let op = 'unknown';
  let uid: string | undefined;
  let lib: unknown;
  let out: CallOut;
  try {
    const data = parseData(req.data);
    const name = data['op'];
    const entry = typeof name === 'string' && Object.hasOwn(OPS, name) ? OPS[name] : undefined;
    if (!entry) throw new ApiError('API_UNSUPPORTED');
    op = name as string;
    if (entry.auth === 'user') uid = userOf(req.auth);
    lib = data['lib'];
    const result = await entry.handler({ deps, uid: uid ?? '', body: data, deadline: started + deps.budgetMs });
    if (result.actor) uid = result.actor;
    out = { ok: true, body: result.body };
  } catch (e) {
    out = { ok: false, error: toApiError(e) };
  }
  deps.log({
    op,
    ...(out.ok ? {} : { code: out.error.code, ...(out.error.reason ? { r: out.error.reason } : {}) }),
    ...(uid ? { u: uid.slice(0, 4) } : {}),
    ...(isId26(lib) ? { l: lib.slice(0, 4) } : {}),
    ms: deps.now().getTime() - started,
  });
  return out;
}
