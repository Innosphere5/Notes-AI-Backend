import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { PHOTOS_BUCKET } from '../services/storage/supabase.js';

const EXT_BY_MIME = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

export function registerUploadRoutes(app, deps) {
  const signSchema = z.object({
    count: z.number().int().min(1).max(deps.env.MAX_PHOTOS_PER_NOTE),
    content_type: z.enum(['image/jpeg', 'image/png', 'image/webp']),
  });

  app.post(
    '/v1/uploads/sign',
    { preHandler: [deps.deviceAuth] },
    async (request) => {
      const { count, content_type } = signSchema.parse(request.body);
      const deviceId = request.deviceId;
      const uploadId = randomUUID();
      const ext = EXT_BY_MIME[content_type];

      const files = await Promise.all(
        Array.from({ length: count }, async (_, idx) => {
          const path = `${deviceId}/${uploadId}/${idx + 1}.${ext}`;
          const signed = await deps.storage.createSignedUploadUrl(
            PHOTOS_BUCKET,
            path
          );
          return {
            path,
            signed_url: signed.signedUrl,
            token: signed.token,
          };
        })
      );

      return { files };
    }
  );
}
