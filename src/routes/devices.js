import { generateDeviceSecret, sha256Hex } from '../lib/hash.js';
import { NOTES_BUCKET, PHOTOS_BUCKET } from '../services/storage/supabase.js';

export function registerDeviceRoutes(app, deps) {
  app.post('/v1/devices', async (_request, reply) => {
    const secret = generateDeviceSecret();
    const secretHash = sha256Hex(secret);
    const device = await deps.db.createDevice(secretHash);
    return reply.status(201).send({
      device_id: device.id,
      device_secret: secret,
    });
  });

  app.get(
    '/v1/devices/me/quota',
    { preHandler: [deps.deviceAuth] },
    async (request) => {
      const [usage, convRate] = await Promise.all([
        deps.quota.getUsage(request.deviceId),
        deps.rateLimiter
          ? deps.rateLimiter.getConversionStatus(request.deviceId).catch(() => null)
          : Promise.resolve(null),
      ]);
      const limit = convRate?.limit ?? usage.max_conversions;
      const dbRemaining = Math.max(0, usage.max_conversions - (usage.conversions ?? 0));
      const remaining =
        typeof convRate?.remaining === 'number'
          ? Math.min(convRate.remaining, dbRemaining)
          : dbRemaining;
      return {
        ...usage,
        limit,
        remaining,
        used: Math.max(0, limit - remaining),
        max_photos_per_note: deps.env?.MAX_PHOTOS_PER_NOTE ?? 10,
        rate_limiter: convRate?.provider ?? 'memory',
        reset_at: convRate?.reset_at ?? null,
      };
    }
  );

  app.delete(
    '/v1/devices/me',
    { preHandler: [deps.deviceAuth] },
    async (request) => {
      const deviceId = request.deviceId;
      const notes = await deps.db.listNoteIdsByDevice(deviceId);

      const photoPaths = [];
      const noteFilePaths = [];

      for (const note of notes) {
        if (Array.isArray(note.image_paths)) {
          photoPaths.push(...note.image_paths);
        }
        if (note.file_paths?.pdf) noteFilePaths.push(note.file_paths.pdf);
        if (note.file_paths?.docx) noteFilePaths.push(note.file_paths.docx);
        if (Array.isArray(note.file_paths?.pages)) {
          noteFilePaths.push(...note.file_paths.pages);
        }
      }

      if (photoPaths.length > 0) {
        await deps.storage.removeObjects(PHOTOS_BUCKET, photoPaths).catch(() => {});
      }
      if (noteFilePaths.length > 0) {
        await deps.storage.removeObjects(NOTES_BUCKET, noteFilePaths).catch(() => {});
      }

      await deps.db.deleteDevice(deviceId);
      deps.deviceAuth?.invalidate?.(deviceId);
      if (deps.cache) {
        await deps.cache.invalidateDeviceAll(deviceId).catch(() => {});
      }
      return { deleted: true };
    }
  );
}
