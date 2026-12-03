import { AppError } from '../lib/errors.js';

export function createQuotaService(db, limits) {
  return {
    async reserve(deviceId, photoCount) {
      const allowed = await db.reserveDailyQuota(
        deviceId,
        photoCount,
        limits.dailyConversions,
        limits.dailyPhotos
      );
      if (!allowed) {
        throw new AppError(
          'QUOTA_EXCEEDED',
          `Daily quota reached (limit ${limits.dailyConversions} conversions and ${limits.dailyPhotos} photos per day)`,
          429
        );
      }
    },

    async refund(deviceId, photoCount) {
      await db.refundDailyQuota(deviceId, photoCount);
    },

    async getUsage(deviceId) {
      const usage = await db.getDailyUsage(deviceId);
      return {
        ...usage,
        max_conversions: limits.dailyConversions,
        max_photos: limits.dailyPhotos,
      };
    },
  };
}
