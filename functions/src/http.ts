// The router: one table of {method, path, auth, handler}, JSON in, JSON out (spec §2.2, §5).
// Framework neutral. index.ts turns an Express request into a Req.
import { userOf } from './auth.ts';
import { isId26 } from './codes.ts';
import type { Deps } from './deps.ts';
import { ApiError, toApiError } from './errors.ts';
import { create, remove as deleteLibrary } from './routes/libraries.ts';
import { join } from './routes/join.ts';
import { meDelete } from './routes/me.ts';
import { remove as removeMember, role } from './routes/members.ts';
import type { Handler } from './routes/types.ts';

export interface Req {
  method: string;
  path: string;
  headers: Record<string, string | undefined>;
  body: Uint8Array | string | undefined;
}

export interface Res {
  status: number;
  body: unknown;
}

interface Route {
  method: 'GET' | 'POST';
  path: string;
  auth: 'none' | 'user';
  handler: Handler;
}

// P1.3 adds GET /v1/health and POST /v1/session (auth none); P1.8 adds POST /v1/keys (auth user).
export const ROUTES: Route[] = [
  { method: 'POST', path: '/v1/libraries', auth: 'user', handler: create },
  { method: 'POST', path: '/v1/join', auth: 'user', handler: join },
  { method: 'POST', path: '/v1/members/role', auth: 'user', handler: role },
  { method: 'POST', path: '/v1/members/remove', auth: 'user', handler: removeMember },
  { method: 'POST', path: '/v1/me/delete', auth: 'user', handler: meDelete },
  { method: 'POST', path: '/v1/libraries/delete', auth: 'user', handler: deleteLibrary },
];

export const MAX_BODY_BYTES = 4096;

function parseBody(raw: Uint8Array | string | undefined): Record<string, unknown> {
  const bytes = raw === undefined ? 0 : typeof raw === 'string' ? Buffer.byteLength(raw) : raw.byteLength;
  if (bytes > MAX_BODY_BYTES) throw new ApiError('BAD_REQUEST');
  let value: unknown;
  try {
    value = JSON.parse(raw === undefined ? '' : typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8'));
  } catch {
    throw new ApiError('BAD_REQUEST');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new ApiError('BAD_REQUEST');
  return value as Record<string, unknown>;
}

export async function handle(deps: Deps, req: Req): Promise<Res> {
  const started = deps.now().getTime();
  const path = req.path.length > 1 ? req.path.replace(/\/+$/, '') : req.path;
  const route = ROUTES.find((r) => r.method === req.method && r.path === path);
  let uid: string | undefined;
  let lib: unknown;
  let res: Res;
  let code: string | undefined;
  try {
    if (!route) throw new ApiError('API_UNSUPPORTED');
    if (route.auth === 'user') uid = await userOf(deps, req.headers['authorization']);
    const body = parseBody(req.body);
    lib = body['lib'];
    const out = await route.handler({ deps, uid: uid ?? '', body, deadline: started + deps.budgetMs });
    res = { status: out.status ?? 200, body: out.body };
  } catch (e) {
    const err = toApiError(e);
    code = err.code;
    res = { status: err.status, body: { error: { code: err.code, ...(err.libs ? { libs: err.libs } : {}) } } };
  }
  deps.log({
    route: route?.path ?? 'unknown',
    status: res.status,
    ...(code ? { code } : {}),
    ...(uid ? { u: uid.slice(0, 4) } : {}),
    ...(isId26(lib) ? { l: lib.slice(0, 4) } : {}),
    ms: deps.now().getTime() - started,
  });
  return res;
}
