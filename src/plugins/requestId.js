import { randomUUID } from 'node:crypto';

export function registerRequestId(app) {
  app.addHook('onRequest', async (request, reply) => {
    const incoming = request.headers['x-request-id'];
    const reqId =
      typeof incoming === 'string' && incoming.trim().length > 0 && incoming.length <= 128
        ? incoming.trim()
        : request.id || randomUUID();
    request.requestId = reqId;
    reply.header('x-request-id', reqId);
  });
}

export function getRequestId(request) {
  return request.requestId ?? request.id;
}
