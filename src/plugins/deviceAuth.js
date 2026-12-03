import { z } from 'zod';
import { AppError } from '../lib/errors.js';
import { sha256Hex, timingSafeEqualHex } from '../lib/hash.js';

const uuidSchema = z.string().uuid();
const AUTH_CACHE_TTL_MS = 60_000;
const LAST_SEEN_THROTTLE_MS = 300_000;

export function makeDeviceAuthPreHandler(db, cache = null) {
  const localCache = new Map();

  const preHandler = async function deviceAuthPreHandler(request) {
    const authHeader = request.headers.authorization;
    if (typeof authHeader !== 'string' || !authHeader.startsWith('Device ')) {
      throw new AppError(
        'UNAUTHORIZED',
        'Missing or invalid Authorization header',
        401
      );
    }

    const rawToken = authHeader.slice(7).trim();
    const colonIdx = rawToken.indexOf(':');
    if (colonIdx <= 0 || colonIdx === rawToken.length - 1) {
      throw new AppError('UNAUTHORIZED', 'Malformed device credentials', 401);
    }

    const deviceId = rawToken.slice(0, colonIdx);
    const deviceSecret = rawToken.slice(colonIdx + 1);

    if (!uuidSchema.safeParse(deviceId).success || deviceSecret.length < 16) {
      throw new AppError('UNAUTHORIZED', 'Invalid device credentials', 401);
    }

    const presentedHash = sha256Hex(deviceSecret);
    const now = Date.now();
    const cached = localCache.get(deviceId);

    if (cached && cached.expiresAt > now) {
      if (!timingSafeEqualHex(presentedHash, cached.secretHash)) {
        throw new AppError('UNAUTHORIZED', 'Invalid device secret', 401);
      }
      request.deviceId = deviceId;
      if (now - cached.lastTouchedAt > LAST_SEEN_THROTTLE_MS) {
        cached.lastTouchedAt = now;
        void db.touchDeviceLastSeen(deviceId).catch(() => {});
      }
      return;
    }

    // Check Upstash Redis cache before querying Supabase
    if (cache) {
      const redisCached = await cache.getDeviceAuth(deviceId).catch(() => null);
      if (redisCached?.secretHash) {
        if (!timingSafeEqualHex(presentedHash, redisCached.secretHash)) {
          throw new AppError('UNAUTHORIZED', 'Invalid device secret', 401);
        }
        if (localCache.size > 5000) localCache.clear();
        localCache.set(deviceId, {
          secretHash: redisCached.secretHash,
          expiresAt: now + AUTH_CACHE_TTL_MS,
          lastTouchedAt: now,
        });
        request.deviceId = deviceId;
        void db.touchDeviceLastSeen(deviceId).catch(() => {});
        return;
      }
    }

    const device = await db.getDeviceById(deviceId);
    if (!device) {
      throw new AppError('UNAUTHORIZED', 'Device not recognized', 401);
    }

    if (!timingSafeEqualHex(presentedHash, device.secret_hash)) {
      throw new AppError('UNAUTHORIZED', 'Invalid device secret', 401);
    }

    if (localCache.size > 5000) localCache.clear();
    localCache.set(device.id, {
      secretHash: device.secret_hash,
      expiresAt: now + AUTH_CACHE_TTL_MS,
      lastTouchedAt: now,
    });
    if (cache) {
      void cache.setDeviceAuth(device.id, device.secret_hash).catch(() => {});
    }

    request.deviceId = device.id;
    void db.touchDeviceLastSeen(device.id).catch(() => {});
  };

  preHandler.invalidate = (deviceId) => {
    localCache.delete(deviceId);
    if (cache) {
      void cache.invalidateDeviceAuth(deviceId).catch(() => {});
    }
  };

  return preHandler;
}
