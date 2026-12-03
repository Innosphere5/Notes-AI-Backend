import { z } from 'zod';
import { AppError } from '../lib/errors.js';

const createTopicSchema = z.object({
  title: z.string().trim().min(1).max(120),
  subject: z.string().trim().max(120).nullable().optional(),
});

const updateTopicSchema = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    subject: z.string().trim().max(120).nullable().optional(),
  })
  .refine((v) => v.title !== undefined || v.subject !== undefined, {
    message: 'At least one of title or subject is required',
  });

const uuidSchema = z.string().uuid();

export function registerTopicRoutes(app, deps) {
  app.get(
    '/v1/topics',
    { preHandler: [deps.deviceAuth] },
    async (request) => {
      if (deps.cache) {
        const cached = await deps.cache.getTopics(request.deviceId).catch(() => null);
        if (Array.isArray(cached)) {
          return { topics: cached };
        }
      }
      const topics = await deps.db.listTopics(request.deviceId);
      if (deps.cache) {
        void deps.cache.setTopics(request.deviceId, topics).catch(() => {});
      }
      return { topics };
    }
  );

  app.post(
    '/v1/topics',
    { preHandler: [deps.deviceAuth] },
    async (request, reply) => {
      const body = createTopicSchema.parse(request.body);
      const topic = await deps.db.createTopic(request.deviceId, body);
      if (deps.cache) {
        await deps.cache.invalidateTopics(request.deviceId).catch(() => {});
      }
      return reply.status(201).send(topic);
    }
  );

  app.patch(
    '/v1/topics/:id',
    { preHandler: [deps.deviceAuth] },
    async (request) => {
      const idCheck = uuidSchema.safeParse(request.params?.id);
      if (!idCheck.success) {
        throw new AppError('INVALID_REQUEST', 'Invalid topic id', 400);
      }
      const body = updateTopicSchema.parse(request.body);
      const updated = await deps.db.updateTopic(
        request.deviceId,
        idCheck.data,
        body
      );
      if (!updated) {
        throw new AppError('NOT_FOUND', 'Topic not found', 404);
      }
      if (deps.cache) {
        await deps.cache.invalidateTopics(request.deviceId).catch(() => {});
      }
      return updated;
    }
  );

  app.delete(
    '/v1/topics/:id',
    { preHandler: [deps.deviceAuth] },
    async (request) => {
      const idCheck = uuidSchema.safeParse(request.params?.id);
      if (!idCheck.success) {
        throw new AppError('INVALID_REQUEST', 'Invalid topic id', 400);
      }
      const deleted = await deps.db.deleteTopic(request.deviceId, idCheck.data);
      if (!deleted) {
        throw new AppError('NOT_FOUND', 'Topic not found', 404);
      }
      if (deps.cache) {
        await deps.cache.invalidateTopics(request.deviceId).catch(() => {});
      }
      return { deleted: true, id: deleted.id };
    }
  );
}
