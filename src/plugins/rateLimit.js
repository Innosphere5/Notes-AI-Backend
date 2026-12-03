import { Ratelimit } from '@upstash/ratelimit';
import { Redis } from '@upstash/redis';
import { AppError } from '../lib/errors.js';

export function parseWindowMs(windowStr = '24 h') {
  const m = String(windowStr).trim().match(/^(\d+)\s*(ms|s|m|h|d)$/i);
  if (!m) return 24 * 60 * 60 * 1000;
  const val = Number(m[1]);
  const unit = m[2].toLowerCase();
  const mult =
    unit === 'ms'
      ? 1
      : unit === 's'
      ? 1000
      : unit === 'm'
      ? 60_000
      : unit === 'h'
      ? 3_600_000
      : 86_400_000;
  return val * mult;
}

export class SlidingWindowLimiter {
  constructor(windowMs = 60_000) {
    this.store = new Map();
    this.windowMs = windowMs;
  }

  check(key, maxRequests, now = Date.now()) {
    const existing = this.store.get(key);
    if (!existing || existing.resetAt <= now) {
      this.store.set(key, { count: 1, resetAt: now + this.windowMs });
      this.pruneIfNeeded(now);
      return null;
    }

    if (existing.count >= maxRequests) {
      return Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
    }

    existing.count += 1;
    return null;
  }

  consume(key, maxRequests, now = Date.now()) {
    const existing = this.store.get(key);
    if (!existing || existing.resetAt <= now) {
      const resetAt = now + this.windowMs;
      this.store.set(key, { count: 1, resetAt });
      this.pruneIfNeeded(now);
      return {
        success: true,
        limit: maxRequests,
        remaining: Math.max(0, maxRequests - 1),
        reset: resetAt,
      };
    }

    if (existing.count >= maxRequests) {
      return {
        success: false,
        limit: maxRequests,
        remaining: 0,
        reset: existing.resetAt,
      };
    }

    existing.count += 1;
    return {
      success: true,
      limit: maxRequests,
      remaining: Math.max(0, maxRequests - existing.count),
      reset: existing.resetAt,
    };
  }

  getRemaining(key, maxRequests, now = Date.now()) {
    const existing = this.store.get(key);
    if (!existing || existing.resetAt <= now) {
      return { remaining: maxRequests, reset: now + this.windowMs, limit: maxRequests };
    }
    return {
      remaining: Math.max(0, maxRequests - existing.count),
      reset: existing.resetAt,
      limit: maxRequests,
    };
  }

  reset() {
    this.store.clear();
  }

  pruneIfNeeded(now) {
    if (this.store.size < 5000) return;
    for (const [k, v] of this.store.entries()) {
      if (v.resetAt <= now) {
        this.store.delete(k);
      }
    }
  }
}

export function createRateLimitController(options = {}) {
  const ipLimitPerMin = options.ipLimitPerMin ?? 240;
  const deviceLimitPerMin = options.deviceLimitPerMin ?? 120;
  const conversionLimit = options.conversionLimit ?? 10;
  const conversionWindow = options.conversionWindow ?? '24 h';
  const conversionWindowMs = parseWindowMs(conversionWindow);
  const logger = options.logger;

  const memoryMinuteLimiter = options.limiter ?? new SlidingWindowLimiter(60_000);
  const memoryConvLimiter =
    options.conversionMemoryLimiter ?? new SlidingWindowLimiter(conversionWindowMs);

  let upstashIp = options.upstashIpLimiter ?? null;
  let upstashDev = options.upstashDeviceLimiter ?? null;
  let upstashConv = options.upstashConversionLimiter ?? null;

  const hasUpstashEnv =
    Boolean(options.upstashUrl) &&
    Boolean(options.upstashToken) &&
    options.useUpstash !== false &&
    options.nodeEnv !== 'test';

  if (hasUpstashEnv && (!upstashIp || !upstashDev || !upstashConv)) {
    const redis =
      options.redis ??
      new Redis({
        url: options.upstashUrl,
        token: options.upstashToken,
      });

    upstashIp =
      upstashIp ??
      new Ratelimit({
        redis,
        limiter: Ratelimit.slidingWindow(ipLimitPerMin, '1 m'),
        prefix: 'notedesk:rl:ip',
        analytics: false,
      });

    upstashDev =
      upstashDev ??
      new Ratelimit({
        redis,
        limiter: Ratelimit.slidingWindow(deviceLimitPerMin, '1 m'),
        prefix: 'notedesk:rl:dev',
        analytics: false,
      });

    upstashConv =
      upstashConv ??
      new Ratelimit({
        redis,
        limiter: Ratelimit.slidingWindow(conversionLimit, conversionWindow),
        prefix: 'notedesk:rl:conv',
        analytics: false,
      });
  }

  const provider = upstashConv ? 'upstash' : 'memory';

  async function checkIp(ip) {
    if (upstashIp) {
      try {
        const res = await upstashIp.limit(`ip:${ip}`);
        if (!res.success) {
          return Math.max(1, Math.ceil((res.reset - Date.now()) / 1000));
        }
        return null;
      } catch (err) {
        logger?.warn?.({ err: err?.message }, 'Upstash IP rate limiter fallback to memory');
      }
    }
    return memoryMinuteLimiter.check(`ip:${ip}`, ipLimitPerMin);
  }

  async function checkDevice(deviceId) {
    if (upstashDev) {
      try {
        const res = await upstashDev.limit(`dev:${deviceId}`);
        if (!res.success) {
          return Math.max(1, Math.ceil((res.reset - Date.now()) / 1000));
        }
        return null;
      } catch (err) {
        logger?.warn?.({ err: err?.message }, 'Upstash device rate limiter fallback to memory');
      }
    }
    return memoryMinuteLimiter.check(`dev:${deviceId}`, deviceLimitPerMin);
  }

  async function consumeConversion(deviceId) {
    if (upstashConv) {
      try {
        const res = await upstashConv.limit(`conv:${deviceId}`);
        const retryAfterS = Math.max(1, Math.ceil((res.reset - Date.now()) / 1000));
        if (!res.success) {
          throw new AppError(
            'RATE_LIMITED',
            `Conversion limit reached: you can use up to ${res.limit} conversions per ${conversionWindow}. Try again in ${Math.ceil(retryAfterS / 60)} min.`,
            429,
            retryAfterS
          );
        }
        return {
          limit: res.limit,
          remaining: res.remaining,
          resetAtMs: res.reset,
          provider: 'upstash',
        };
      } catch (err) {
        if (err instanceof AppError) throw err;
        logger?.warn?.({ err: err?.message }, 'Upstash conversion limiter fallback to memory');
      }
    }

    const memRes = memoryConvLimiter.consume(`conv:${deviceId}`, conversionLimit);
    const retryAfterS = Math.max(1, Math.ceil((memRes.reset - Date.now()) / 1000));
    if (!memRes.success) {
      throw new AppError(
        'RATE_LIMITED',
        `Conversion limit reached: you can use up to ${memRes.limit} conversions per ${conversionWindow}.`,
        429,
        retryAfterS
      );
    }
    return {
      limit: memRes.limit,
      remaining: memRes.remaining,
      resetAtMs: memRes.reset,
      provider: 'memory',
    };
  }

  async function getConversionStatus(deviceId) {
    if (upstashConv) {
      try {
        const res = await upstashConv.getRemaining(`conv:${deviceId}`);
        const remaining = Math.max(0, res.remaining ?? conversionLimit);
        return {
          limit: conversionLimit,
          remaining,
          used: Math.max(0, conversionLimit - remaining),
          reset_at: res.reset ? new Date(res.reset).toISOString() : null,
          window: conversionWindow,
          provider: 'upstash',
        };
      } catch (err) {
        logger?.warn?.({ err: err?.message }, 'Upstash getRemaining fallback to memory');
      }
    }
    const mem = memoryConvLimiter.getRemaining(`conv:${deviceId}`, conversionLimit);
    return {
      limit: conversionLimit,
      remaining: mem.remaining,
      used: Math.max(0, conversionLimit - mem.remaining),
      reset_at: new Date(mem.reset).toISOString(),
      window: conversionWindow,
      provider: 'memory',
    };
  }

  return {
    provider,
    checkIp,
    checkDevice,
    consumeConversion,
    getConversionStatus,
    reset() {
      memoryMinuteLimiter.reset();
      memoryConvLimiter.reset();
    },
  };
}

export function registerRateLimit(app, options) {
  const controller = options.controller ?? createRateLimitController(options);

  app.addHook('onRequest', async (request) => {
    if (
      request.url === '/' ||
      request.url === '/favicon.ico' ||
      request.url === '/healthz' ||
      request.url === '/readyz'
    ) {
      return;
    }

    const ip = request.ip || 'unknown';
    const ipRetry = await controller.checkIp(ip);
    if (ipRetry !== null) {
      throw new AppError(
        'RATE_LIMITED',
        'Too many requests from this IP address',
        429,
        ipRetry
      );
    }

    const authHeader = request.headers.authorization;
    if (typeof authHeader === 'string' && authHeader.startsWith('Device ')) {
      const tokenPart = authHeader.slice(7).trim();
      const colonIdx = tokenPart.indexOf(':');
      if (colonIdx > 0) {
        const deviceId = tokenPart.slice(0, colonIdx);
        const devRetry = await controller.checkDevice(deviceId);
        if (devRetry !== null) {
          throw new AppError(
            'RATE_LIMITED',
            'Too many requests from this device',
            429,
            devRetry
          );
        }
      }
    }
  });

  return controller;
}
