import { Redis } from '@upstash/redis';

export function createCacheService(options = {}) {
  const logger = options.logger;
  const defaultTtlS = options.defaultTtlS ?? 300;
  const prefix = options.prefix ?? 'notedesk:cache';

  const memoryStore = new Map();

  let redis = options.redis ?? null;
  const hasUpstash =
    Boolean(options.upstashUrl) &&
    Boolean(options.upstashToken) &&
    options.useUpstash !== false &&
    options.nodeEnv !== 'test';

  if (hasUpstash && !redis) {
    redis = new Redis({
      url: options.upstashUrl,
      token: options.upstashToken,
    });
  }

  const provider = redis ? 'upstash' : 'memory';

  function k(key) {
    return `${prefix}:${key}`;
  }

  function pruneMemory() {
    if (memoryStore.size < 2000) return;
    const now = Date.now();
    for (const [mk, mv] of memoryStore.entries()) {
      if (mv.expiresAt <= now) {
        memoryStore.delete(mk);
      }
    }
  }

  async function getJson(key) {
    const fullKey = k(key);
    if (redis) {
      try {
        const val = await redis.get(fullKey);
        if (val === null || val === undefined) return null;
        if (typeof val === 'string') {
          try {
            return JSON.parse(val);
          } catch {
            return val;
          }
        }
        return val;
      } catch (err) {
        logger?.warn?.({ err: err?.message, key }, 'Redis cache get fallback to memory');
      }
    }
    const entry = memoryStore.get(fullKey);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      memoryStore.delete(fullKey);
      return null;
    }
    return entry.value;
  }

  async function setJson(key, value, ttlS = defaultTtlS) {
    const fullKey = k(key);
    const ttl = Math.max(1, Math.round(ttlS));
    if (redis) {
      try {
        await redis.set(fullKey, JSON.stringify(value), { ex: ttl });
        return;
      } catch (err) {
        logger?.warn?.({ err: err?.message, key }, 'Redis cache set fallback to memory');
      }
    }
    pruneMemory();
    memoryStore.set(fullKey, {
      value,
      expiresAt: Date.now() + ttl * 1000,
    });
  }

  async function del(key) {
    const fullKey = k(key);
    if (redis) {
      try {
        await redis.del(fullKey);
      } catch (err) {
        logger?.warn?.({ err: err?.message, key }, 'Redis cache del fallback');
      }
    }
    memoryStore.delete(fullKey);
  }

  async function getVersion(nsKey) {
    const fullKey = k(`ver:${nsKey}`);
    if (redis) {
      try {
        const val = await redis.get(fullKey);
        return Number(val) || 1;
      } catch {
        // fallback to memory
      }
    }
    const entry = memoryStore.get(fullKey);
    return Number(entry?.value) || 1;
  }

  async function bumpVersion(nsKey) {
    const fullKey = k(`ver:${nsKey}`);
    if (redis) {
      try {
        return await redis.incr(fullKey);
      } catch {
        // fallback to memory
      }
    }
    const next = (Number(memoryStore.get(fullKey)?.value) || 1) + 1;
    memoryStore.set(fullKey, { value: next, expiresAt: Date.now() + 86_400_000 });
    return next;
  }

  // Domain-specific cache helpers
  return {
    provider,
    getJson,
    setJson,
    del,
    getVersion,
    bumpVersion,

    async getDeviceAuth(deviceId) {
      return getJson(`devauth:${deviceId}`);
    },
    async setDeviceAuth(deviceId, secretHash) {
      await setJson(`devauth:${deviceId}`, { secretHash }, 300);
    },
    async invalidateDeviceAuth(deviceId) {
      await del(`devauth:${deviceId}`);
    },

    async getTopics(deviceId) {
      return getJson(`topics:${deviceId}`);
    },
    async setTopics(deviceId, topics) {
      await setJson(`topics:${deviceId}`, topics, 300);
    },
    async invalidateTopics(deviceId) {
      await del(`topics:${deviceId}`);
    },

    async getNotesList(deviceId, { topicId = '', cursor = '', limit = 20 }) {
      const ver = await getVersion(`notes_list:${deviceId}`);
      return getJson(`notes_list:${deviceId}:v${ver}:${topicId}:${cursor}:${limit}`);
    },
    async setNotesList(deviceId, { topicId = '', cursor = '', limit = 20 }, payload) {
      const ver = await getVersion(`notes_list:${deviceId}`);
      await setJson(
        `notes_list:${deviceId}:v${ver}:${topicId}:${cursor}:${limit}`,
        payload,
        180
      );
    },

    async getNoteDetail(deviceId, noteId) {
      return getJson(`note:${deviceId}:${noteId}`);
    },
    async setNoteDetail(deviceId, noteId, payload, ttlS) {
      const ttl = ttlS ?? (payload?.status === 'ready' || payload?.status === 'failed' ? 300 : 2);
      await setJson(`note:${deviceId}:${noteId}`, payload, ttl);
    },

    async getNotePreview(noteId, version, format) {
      return getJson(`preview:${noteId}:v${version}:${format}`);
    },
    async setNotePreview(noteId, version, format, payload) {
      await setJson(`preview:${noteId}:v${version}:${format}`, payload, 600);
    },

    async invalidateNote(deviceId, noteId) {
      await Promise.all([
        del(`note:${deviceId}:${noteId}`),
        bumpVersion(`notes_list:${deviceId}`),
        del(`preview:${noteId}:v1:pdf`),
        del(`preview:${noteId}:v1:docx`),
      ]);
    },

    async invalidateNoteVersioned(deviceId, noteId, version = 1) {
      await Promise.all([
        del(`note:${deviceId}:${noteId}`),
        bumpVersion(`notes_list:${deviceId}`),
        del(`preview:${noteId}:v${version}:pdf`),
        del(`preview:${noteId}:v${version}:docx`),
      ]);
    },

    async invalidateDeviceAll(deviceId) {
      await Promise.all([
        del(`devauth:${deviceId}`),
        del(`topics:${deviceId}`),
        bumpVersion(`notes_list:${deviceId}`),
      ]);
    },

    async getAiStageA(cacheKey) {
      return getJson(`ai:stageA:${cacheKey}`);
    },
    async setAiStageA(cacheKey, extraction) {
      await setJson(`ai:stageA:${cacheKey}`, extraction, 7 * 86_400);
    },

    async getAiStageB(cacheKey) {
      return getJson(`ai:stageB:${cacheKey}`);
    },
    async setAiStageB(cacheKey, noteDoc) {
      await setJson(`ai:stageB:${cacheKey}`, noteDoc, 7 * 86_400);
    },
  };
}
