import { z } from 'zod';
import { AppError } from '../lib/errors.js';
import { NOTES_BUCKET } from '../services/storage/supabase.js';

const uuidSchema = z.string().uuid();
const exportBodySchema = z.object({
  format: z.enum(['pdf', 'docx', 'png']),
});

export function registerExportRoutes(app, deps) {
  app.post(
    '/v1/notes/:id/exports',
    { preHandler: [deps.deviceAuth] },
    async (request, reply) => {
      const idCheck = uuidSchema.safeParse(request.params?.id);
      if (!idCheck.success) {
        throw new AppError('INVALID_REQUEST', 'Invalid note id', 400);
      }
      const { format } = exportBodySchema.parse(request.body);

      const note = await deps.db.getNoteById(request.deviceId, idCheck.data);
      if (!note) {
        throw new AppError('NOT_FOUND', 'Note not found', 404);
      }
      if (note.status !== 'ready') {
        throw new AppError(
          'INVALID_REQUEST',
          'Note exports are only available once rendering is ready',
          400
        );
      }

      let objectPath = null;
      if (format === 'pdf') {
        objectPath = note.file_paths?.pdf ?? null;
      } else if (format === 'docx') {
        objectPath = note.file_paths?.docx ?? null;
      } else if (format === 'png') {
        objectPath = note.file_paths?.pages?.[0] ?? null;
        if (!objectPath) {
          return reply.status(501).send({
            error: {
              code: 'INVALID_REQUEST',
              message:
                'PNG page export is not enabled on this deployment; use pdf or docx',
              request_id: request.requestId ?? request.id,
            },
          });
        }
      }

      if (!objectPath) {
        throw new AppError('NOT_FOUND', `Export file for ${format} not found`, 404);
      }

      const url = await deps.storage.createSignedUrl(
        NOTES_BUCKET,
        objectPath,
        deps.env.SIGNED_URL_TTL_S
      );
      const expiresAt = new Date(
        Date.now() + deps.env.SIGNED_URL_TTL_S * 1000
      ).toISOString();

      return { url, expires_at: expiresAt };
    }
  );
}
