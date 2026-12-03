export function defaultStatusForCode(code) {
  switch (code) {
    case 'INVALID_REQUEST':
      return 400;
    case 'UNAUTHORIZED':
      return 401;
    case 'NOT_FOUND':
      return 404;
    case 'QUOTA_EXCEEDED':
    case 'RATE_LIMITED':
      return 429;
    case 'AI_UNAVAILABLE':
      return 503;
    case 'AI_BAD_OUTPUT':
      return 502;
    case 'NO_TEXT_FOUND':
      return 422;
    case 'INTERNAL':
    default:
      return 500;
  }
}

export class AppError extends Error {
  constructor(code, message, statusCode, retryAfterS) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.statusCode = statusCode ?? defaultStatusForCode(code);
    this.retryAfterS = retryAfterS;
  }
}

export function formatErrorResponse(requestId, code, message, retryAfterS) {
  const errObj = {
    code,
    message,
    request_id: requestId,
  };
  if (typeof retryAfterS === 'number') {
    errObj.retry_after_s = retryAfterS;
  }
  return { error: errObj };
}
