// Error codes of the API and the one error type routes throw. Each code maps to an HttpsError code (D36 §2.4);
// the client switches on `details.code`.
export const RPC = {
  BAD_REQUEST: 'invalid-argument',
  UNAUTHENTICATED: 'unauthenticated',
  NOT_MEMBER: 'permission-denied',
  NOT_ALLOWED: 'permission-denied',
  MEMBER_GONE: 'not-found',
  API_UNSUPPORTED: 'unimplemented',
  LAST_ADMIN: 'failed-precondition',
  SOLE_ADMIN: 'failed-precondition',
  LIBRARY_EXISTS: 'already-exists',
  INVITE_INVALID: 'failed-precondition',
  CREATOR_CODE_INVALID: 'failed-precondition',
  BUSY: 'resource-exhausted',
  INTERNAL: 'internal',
  UNAVAILABLE: 'unavailable',
  NOT_CONFIGURED: 'failed-precondition',
  KEY_UNAVAILABLE: 'failed-precondition',
  TOKEN_INVALID: 'unauthenticated',
  TOKEN_STALE: 'unauthenticated',
  WRONG_CLIENT: 'failed-precondition',
} as const;

export type ErrorCode = keyof typeof RPC;
export type RpcCode = (typeof RPC)[ErrorCode];

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly rpc: RpcCode;
  readonly libs?: string[];
  /** One word for the log line. Never sent to the client. */
  readonly reason?: string;

  constructor(code: ErrorCode, libs?: string[], reason?: string) {
    super(code);
    this.code = code;
    this.rpc = RPC[code];
    if (libs) this.libs = libs;
    if (reason) this.reason = reason;
  }

  /** What the client gets in `details`. */
  details(): { code: ErrorCode; libs?: string[] } {
    return { code: this.code, ...(this.libs ? { libs: this.libs } : {}) };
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
