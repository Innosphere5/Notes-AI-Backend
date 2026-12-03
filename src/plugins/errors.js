import { ZodError } from 'zod';
import { AppError, formatErrorResponse } from '../lib/errors.js';
import { getRequestId } from './requestId.js';

export function registerErrorHandler(app) {
  app.setNotFoundHandler((request, reply) => {
    const requestId = getRequestId(request);
    return reply
      .status(404)
      .send(formatErrorResponse(requestId, 'NOT_FOUND', 'Route not found'));
  });

  app.setErrorHandler((error, request, reply) => {
    const requestId = getRequestId(request);

    if (error instanceof AppError) {
      if (typeof error.retryAfterS === 'number') {
        reply.header('Retry-After', String(error.retryAfterS));
      }
      return reply
        .status(error.statusCode)
        .send(
          formatErrorResponse(
            requestId,
            error.code,
            error.message,
            error.retryAfterS
          )
        );
    }

    if (error instanceof ZodError) {
      const summary = error.issues
        .map((i) => `${i.path.join('.') || 'body'}: ${i.message}`)
        .join('; ');
      return reply
        .status(400)
        .send(formatErrorResponse(requestId, 'INVALID_REQUEST', summary));
    }

    if (error?.validation || error?.statusCode === 400) {
      return reply
        .status(400)
        .send(
          formatErrorResponse(
            requestId,
            'INVALID_REQUEST',
            error.message || 'Invalid request'
          )
        );
    }

    if (error?.statusCode === 413) {
      return reply
        .status(413)
        .send(
          formatErrorResponse(
            requestId,
            'INVALID_REQUEST',
            'Request body exceeds size limit'
          )
        );
    }

    request.log.error(
      { request_id: requestId, err_name: error?.name, err_msg: error?.message },
      'Unhandled error'
    );

    return reply
      .status(500)
      .send(
        formatErrorResponse(
          requestId,
          'INTERNAL',
          'An unexpected internal error occurred'
        )
      );
  });
}
