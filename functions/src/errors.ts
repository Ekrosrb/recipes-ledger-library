// Error codes of the API (spec §6) and the one error type routes throw.
export const STATUS = {
  BAD_REQUEST: 400,
  UNAUTHENTICATED: 401,
  NOT_MEMBER: 403,
  NOT_ALLOWED: 403,
  MEMBER_GONE: 404,
  API_UNSUPPORTED: 404,
  LAST_ADMIN: 409,
  SOLE_ADMIN: 409,
  LIBRARY_EXISTS: 409,
  INVITE_INVALID: 410,
  CREATOR_CODE_INVALID: 410,
  BUSY: 429,
  INTERNAL: 500,
  UNAVAILABLE: 503,
  NOT_CONFIGURED: 503,
  KEY_UNAVAILABLE: 503,
} as const;

export type ErrorCode = keyof typeof STATUS;

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly libs?: string[];

  constructor(code: ErrorCode, libs?: string[]) {
    super(code);
    this.code = code;
    this.status = STATUS[code];
    if (libs) this.libs = libs;
  }
}

// gRPC codes the Admin SDK puts on Firestore errors.
const GRPC_ABORTED = 10;
const GRPC_DEADLINE_EXCEEDED = 4;
const GRPC_RESOURCE_EXHAUSTED = 8;
const GRPC_UNAVAILABLE = 14;

export function toApiError(e: unknown): ApiError {
  if (e instanceof ApiError) return e;
  const code = typeof e === 'object' && e !== null ? (e as { code?: unknown }).code : undefined;
  if (code === GRPC_RESOURCE_EXHAUSTED) return new ApiError('BUSY');
  if (code === GRPC_UNAVAILABLE || code === GRPC_DEADLINE_EXCEEDED || code === GRPC_ABORTED) return new ApiError('UNAVAILABLE');
  return new ApiError('INTERNAL');
}
