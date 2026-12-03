export class AllKeysCoolingDownError extends Error {
  constructor(earliestCooldownEndMs, message = 'All Gemini keys are cooling down') {
    super(message);
    this.name = 'AllKeysCoolingDownError';
    this.earliestCooldownEndMs = earliestCooldownEndMs;
  }
}

export class AiBadOutputError extends Error {
  constructor(message, details) {
    super(message);
    this.name = 'AiBadOutputError';
    this.details = details;
  }
}

export class AiSafetyBlockError extends Error {
  constructor(message = 'Model blocked content for safety') {
    super(message);
    this.name = 'AiSafetyBlockError';
  }
}

export class AiMaxTokensError extends Error {
  constructor(message = 'Model output hit MAX_TOKENS') {
    super(message);
    this.name = 'AiMaxTokensError';
  }
}

export class AiUnavailableError extends Error {
  constructor(message = 'Gemini AI service unavailable') {
    super(message);
    this.name = 'AiUnavailableError';
  }
}

export class Semaphore {
  constructor(maxConcurrent) {
    this.maxConcurrent = Math.max(1, maxConcurrent);
    this.active = 0;
    this.waiters = [];
  }

  async run(fn) {
    await this.acquire();
    try {
      return await fn();
    } finally {
      this.release();
    }
  }

  acquire() {
    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.waiters.push(resolve);
    });
  }

  release() {
    const next = this.waiters.shift();
    if (next) {
      next();
    } else {
      this.active = Math.max(0, this.active - 1);
    }
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseHttpStatus(err) {
  if (!err) return null;
  if (typeof err.status === 'number') return err.status;
  if (typeof err.httpStatus === 'number') return err.httpStatus;
  if (typeof err.statusCode === 'number') return err.statusCode;
  const msg = String(err.message ?? '');
  if (msg.includes('RESOURCE_EXHAUSTED') || msg.includes('429')) return 429;
  if (msg.includes('403') || msg.includes('PERMISSION_DENIED')) return 403;
  if (msg.includes('401') || msg.includes('UNAUTHENTICATED')) return 401;
  if (msg.includes('400') || msg.includes('INVALID_ARGUMENT')) return 400;
  if (msg.includes('503') || msg.includes('UNAVAILABLE')) return 503;
  return null;
}

function parseRetryAfterSeconds(err) {
  const raw =
    err?.retryAfterSeconds ??
    err?.headers?.['retry-after'] ??
    err?.response?.headers?.get?.('retry-after');
  if (raw !== undefined && raw !== null) {
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

export class GeminiKeyPool {
  constructor({
    keys,
    rpmPerKey = 15,
    concurrency = 3,
    logger,
    sleepFn = sleep,
    nowFn = () => Date.now(),
  }) {
    this.rpmPerKey = rpmPerKey;
    this.semaphore = new Semaphore(concurrency);
    this.logger = logger;
    this.sleep = sleepFn;
    this.now = nowFn;

    const seenApiKeys = new Set();
    this.keys = [];
    keys.forEach((k, index) => {
      if (!k || typeof k.apiKey !== 'string') return;
      const trimmed = k.apiKey.trim();
      if (!trimmed || seenApiKeys.has(trimmed)) return;
      seenApiKeys.add(trimmed);
      this.keys.push({
        alias: k.alias || `key${index + 1}`,
        apiKey: trimmed,
        cooldownUntil: 0,
        consecutiveFailures: 0,
        disabled: false,
        lastUsedAt: 0,
        tokens: rpmPerKey,
        lastRefillAt: nowFn(),
      });
    });
  }

  getReadiness() {
    const active = this.keys.filter((k) => !k.disabled);
    return {
      configuredCount: this.keys.length,
      activeCount: active.length,
      keys: this.keys.map((k) => ({
        alias: k.alias,
        disabled: k.disabled,
        coolingDown: k.cooldownUntil > this.now(),
      })),
    };
  }

  refillBucket(keyState, now) {
    const elapsedMs = Math.max(0, now - keyState.lastRefillAt);
    const refill = (elapsedMs / 60_000) * this.rpmPerKey;
    if (refill > 0) {
      keyState.tokens = Math.min(this.rpmPerKey, keyState.tokens + refill);
      keyState.lastRefillAt = now;
    }
  }

  pickNextKey(excludeAliases = new Set()) {
    const now = this.now();
    const enabled = this.keys.filter((k) => !k.disabled);
    if (enabled.length === 0) {
      throw new AiUnavailableError('No enabled Gemini API keys available');
    }

    const candidates = [];
    for (const k of enabled) {
      if (excludeAliases.has(k.alias)) continue;
      this.refillBucket(k, now);
      if (k.cooldownUntil <= now && k.tokens >= 1) {
        candidates.push(k);
      }
    }

    if (candidates.length > 0) {
      candidates.sort((a, b) => a.lastUsedAt - b.lastUsedAt);
      const chosen = candidates[0];
      chosen.tokens -= 1;
      chosen.lastUsedAt = now;
      return chosen;
    }

    // Check if all enabled keys are in cooldown or empty token bucket
    const cooldownEnds = enabled.map((k) => {
      if (k.cooldownUntil > now) return k.cooldownUntil;
      // token bucket refill time for 1 token
      const needed = Math.max(0, 1 - k.tokens);
      const waitMs = Math.ceil((needed / this.rpmPerKey) * 60_000);
      return now + Math.max(1000, waitMs);
    });
    const earliest = Math.min(...cooldownEnds);
    throw new AllKeysCoolingDownError(earliest);
  }

  markRateLimited(keyState, retryAfterSeconds) {
    const now = this.now();
    keyState.consecutiveFailures += 1;
    const baseSeconds =
      retryAfterSeconds ??
      Math.min(900, 60 * Math.pow(2, keyState.consecutiveFailures - 1));
    keyState.cooldownUntil = now + baseSeconds * 1000;
  }

  markSuccess(keyState) {
    keyState.consecutiveFailures = 0;
    keyState.cooldownUntil = 0;
  }

  markDisabled(keyState) {
    keyState.disabled = true;
    this.logger?.error(
      { key_alias: keyState.alias },
      'Gemini API key disabled due to 401/403 authentication failure'
    );
  }

  async execute(fn, { maxRounds } = {}) {
    const rounds = maxRounds ?? Math.max(3, this.keys.length + 2);
    return this.semaphore.run(async () => {
      const triedRateLimited = new Set();

      for (let round = 0; round < rounds; round += 1) {
        let keyState;
        try {
          keyState = this.pickNextKey(triedRateLimited);
        } catch (err) {
          if (err instanceof AllKeysCoolingDownError) {
            throw err;
          }
          throw err;
        }

        // Try on chosen key, with at most 1 quick retry after 1s on 5xx/network/timeout
        for (let sameKeyTry = 0; sameKeyTry < 2; sameKeyTry += 1) {
          try {
            const result = await fn(keyState);
            this.markSuccess(keyState);
            return result;
          } catch (err) {
            if (
              err instanceof AiBadOutputError ||
              err instanceof AiSafetyBlockError ||
              err instanceof AiMaxTokensError
            ) {
              // Do not fail over on 400 / schema rejection / safety / max tokens
              throw err;
            }

            const status = parseHttpStatus(err);

            if (status === 401 || status === 403) {
              this.markDisabled(keyState);
              break; // fail over immediately to another key
            }

            if (status === 400) {
              throw new AiBadOutputError(
                err?.message || 'Gemini rejected request (400)',
                err
              );
            }

            if (status === 404) {
              // Model unavailable on this key's project; fail over to another key
              triedRateLimited.add(keyState.alias);
              break;
            }

            if (status === 429) {
              const retryAfter = parseRetryAfterSeconds(err);
              this.markRateLimited(keyState, retryAfter);
              triedRateLimited.add(keyState.alias);
              break; // retry immediately on the other key in next loop iteration
            }

            // 5xx, 503, timeout, or network error
            keyState.consecutiveFailures += 1;
            if (status === 503 && this.keys.filter((k) => !k.disabled).length > 1) {
              triedRateLimited.add(keyState.alias);
              break; // switch immediately to another healthy key on 503 spike
            }
            if (sameKeyTry === 0) {
              await this.sleep(1000);
              continue;
            }
            // After 1 retry on same key, switch keys with exponential backoff + jitter
            const backoffMs = Math.min(
              8000,
              1000 * Math.pow(2, round) + Math.floor(Math.random() * 400)
            );
            await this.sleep(backoffMs);
            break;
          }
        }
      }

      throw new AiUnavailableError('Gemini AI failed after maximum failover rounds');
    });
  }
}
