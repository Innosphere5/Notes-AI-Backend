import { randomUUID } from 'node:crypto';
import sharp from 'sharp';

export function createInMemoryDb() {
  const devices = new Map();
  const topics = new Map();
  const notes = new Map();
  const jobs = new Map();
  const aiCalls = [];
  const dailyUsage = new Map();

  return {
    devices,
    topics,
    notes,
    jobs,
    aiCalls,
    dailyUsage,

    async ping() {
      return true;
    },

    async createDevice(secretHash) {
      const id = randomUUID();
      const row = {
        id,
        secret_hash: secretHash,
        owner_id: null,
        created_at: new Date().toISOString(),
        last_seen_at: new Date().toISOString(),
      };
      devices.set(id, row);
      return row;
    },

    async getDeviceById(deviceId) {
      return devices.get(deviceId) ?? null;
    },

    async touchDeviceLastSeen(deviceId) {
      const d = devices.get(deviceId);
      if (d) d.last_seen_at = new Date().toISOString();
    },

    async deleteDevice(deviceId) {
      devices.delete(deviceId);
      for (const [id, t] of topics.entries()) {
        if (t.device_id === deviceId) topics.delete(id);
      }
      for (const [id, n] of notes.entries()) {
        if (n.device_id === deviceId) {
          notes.delete(id);
          for (const [jid, j] of jobs.entries()) {
            if (j.note_id === id) jobs.delete(jid);
          }
        }
      }
      for (const k of dailyUsage.keys()) {
        if (k.startsWith(`${deviceId}:`)) dailyUsage.delete(k);
      }
    },

    async listTopics(deviceId) {
      return [...topics.values()]
        .filter((t) => t.device_id === deviceId)
        .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    },

    async getTopicById(deviceId, topicId) {
      const t = topics.get(topicId);
      return t && t.device_id === deviceId ? t : null;
    },

    async createTopic(deviceId, { title, subject }) {
      const now = new Date().toISOString();
      const row = {
        id: randomUUID(),
        device_id: deviceId,
        title,
        subject: subject ?? null,
        created_at: now,
        updated_at: now,
      };
      topics.set(row.id, row);
      return row;
    },

    async updateTopic(deviceId, topicId, { title, subject }) {
      const t = topics.get(topicId);
      if (!t || t.device_id !== deviceId) return null;
      if (title !== undefined) t.title = title;
      if (subject !== undefined) t.subject = subject;
      t.updated_at = new Date().toISOString();
      return t;
    },

    async deleteTopic(deviceId, topicId) {
      const t = topics.get(topicId);
      if (!t || t.device_id !== deviceId) return null;
      topics.delete(topicId);
      for (const n of notes.values()) {
        if (n.topic_id === topicId) n.topic_id = null;
      }
      return { id: topicId };
    },

    async getNoteByIdempotencyKey(deviceId, idempotencyKey) {
      for (const n of notes.values()) {
        if (n.device_id === deviceId && n.idempotency_key === idempotencyKey) {
          return n;
        }
      }
      return null;
    },

    async createNote({
      deviceId,
      topicId,
      title,
      options,
      imagePaths,
      idempotencyKey,
    }) {
      if (idempotencyKey) {
        const existing = await this.getNoteByIdempotencyKey(
          deviceId,
          idempotencyKey
        );
        if (existing) {
          throw new Error('duplicate key value violates unique constraint');
        }
      }
      const now = new Date().toISOString();
      const row = {
        id: randomUUID(),
        device_id: deviceId,
        topic_id: topicId ?? null,
        title: title ?? '',
        status: 'queued',
        stage: 'preparing',
        progress_current: 0,
        progress_total: imagePaths.length,
        options,
        image_paths: imagePaths,
        pages_json: null,
        content_json: null,
        content_version: 1,
        flags: [],
        file_paths: {},
        error_code: null,
        error_message: null,
        idempotency_key: idempotencyKey ?? null,
        created_at: now,
        updated_at: now,
      };
      notes.set(row.id, row);
      return row;
    },

    async listNotes(deviceId, { topicId, cursor, limit = 20 }) {
      let list = [...notes.values()].filter((n) => n.device_id === deviceId);
      if (topicId) list = list.filter((n) => n.topic_id === topicId);
      if (cursor) list = list.filter((n) => n.created_at < cursor);
      list.sort((a, b) => b.created_at.localeCompare(a.created_at));
      const hasMore = list.length > limit;
      const items = hasMore ? list.slice(0, limit) : list;
      const nextCursor = hasMore ? items[items.length - 1]?.created_at ?? null : null;
      return { items, nextCursor };
    },

    async getNoteById(deviceId, noteId) {
      const n = notes.get(noteId);
      return n && n.device_id === deviceId ? n : null;
    },

    async getNoteByIdInternal(noteId) {
      return notes.get(noteId) ?? null;
    },

    async listNoteIdsByDevice(deviceId) {
      return [...notes.values()].filter((n) => n.device_id === deviceId);
    },

    async updateNoteProgress(noteId, patch) {
      const n = notes.get(noteId);
      if (!n) throw new Error('Note not found');
      Object.assign(n, patch, { updated_at: new Date().toISOString() });
      return n;
    },

    async updateNoteContentOptimistic(
      deviceId,
      noteId,
      baseVersion,
      nextContentJson,
      nextTitle
    ) {
      const n = notes.get(noteId);
      if (!n || n.device_id !== deviceId || n.content_version !== baseVersion) {
        return null;
      }
      Object.assign(n, {
        content_json: nextContentJson,
        content_version: baseVersion + 1,
        title: nextTitle ?? nextContentJson.title,
        flags: nextContentJson.flags ?? [],
        status: 'rendering',
        stage: 'writing',
        error_code: null,
        error_message: null,
        updated_at: new Date().toISOString(),
      });
      return n;
    },

    async deleteNote(deviceId, noteId) {
      const n = notes.get(noteId);
      if (!n || n.device_id !== deviceId) return null;
      notes.delete(noteId);
      return n;
    },

    async enqueueJob({ noteId, kind = 'generate', runAfter = new Date().toISOString() }) {
      const row = {
        id: randomUUID(),
        note_id: noteId,
        kind,
        status: 'queued',
        attempts: 0,
        max_attempts: 5,
        run_after: runAfter,
        locked_by: null,
        locked_until: null,
        last_error: null,
        created_at: new Date().toISOString(),
      };
      jobs.set(row.id, row);
      return row;
    },

    async claimJob(workerId, leaseSeconds = 300) {
      const nowMs = Date.now();
      const candidates = [...jobs.values()]
        .filter((j) => {
          if (j.status === 'queued' && Date.parse(j.run_after) <= nowMs) {
            return true;
          }
          if (j.status === 'running' && j.locked_until && Date.parse(j.locked_until) < nowMs) {
            return true;
          }
          return false;
        })
        .sort((a, b) => a.run_after.localeCompare(b.run_after));

      const chosen = candidates[0];
      if (!chosen) return null;
      chosen.status = 'running';
      chosen.attempts += 1;
      chosen.locked_by = workerId;
      chosen.locked_until = new Date(nowMs + leaseSeconds * 1000).toISOString();
      return { ...chosen };
    },

    async heartbeatJob(jobId, workerId, leaseSeconds = 300) {
      const j = jobs.get(jobId);
      if (j && j.locked_by === workerId && j.status === 'running') {
        j.locked_until = new Date(Date.now() + leaseSeconds * 1000).toISOString();
      }
    },

    async completeJob(jobId) {
      const j = jobs.get(jobId);
      if (j) {
        j.status = 'done';
        j.locked_by = null;
        j.locked_until = null;
      }
    },

    async releaseJobForRetry(
      jobId,
      { runAfter, lastError, decrementAttempt = false, currentAttempts }
    ) {
      const j = jobs.get(jobId);
      if (j) {
        j.status = 'queued';
        j.run_after = runAfter;
        j.locked_by = null;
        j.locked_until = null;
        j.last_error = lastError ?? null;
        if (decrementAttempt && typeof currentAttempts === 'number') {
          j.attempts = Math.max(0, currentAttempts - 1);
        }
      }
    },

    async failJob(jobId, lastError) {
      const j = jobs.get(jobId);
      if (j) {
        j.status = 'failed';
        j.locked_by = null;
        j.locked_until = null;
        j.last_error = lastError ?? null;
      }
    },

    async recordAiCall(entry) {
      aiCalls.push({ ...entry, created_at: new Date().toISOString() });
    },

    async reserveDailyQuota(deviceId, photoCount, maxConversions, maxPhotos) {
      const day = new Date().toISOString().slice(0, 10);
      const key = `${deviceId}:${day}`;
      const cur = dailyUsage.get(key) ?? { conversions: 0, photos: 0 };
      if (cur.conversions + 1 > maxConversions || cur.photos + photoCount > maxPhotos) {
        return false;
      }
      dailyUsage.set(key, {
        conversions: cur.conversions + 1,
        photos: cur.photos + photoCount,
      });
      return true;
    },

    async refundDailyQuota(deviceId, photoCount) {
      const day = new Date().toISOString().slice(0, 10);
      const key = `${deviceId}:${day}`;
      const cur = dailyUsage.get(key);
      if (cur) {
        cur.conversions = Math.max(0, cur.conversions - 1);
        cur.photos = Math.max(0, cur.photos - photoCount);
      }
    },

    async getDailyUsage(deviceId) {
      const day = new Date().toISOString().slice(0, 10);
      return dailyUsage.get(`${deviceId}:${day}`) ?? { conversions: 0, photos: 0 };
    },

    async findExpiredPhotoCleanupNotes(retentionDays) {
      const cutoff = Date.now() - retentionDays * 86400_000;
      return [...notes.values()].filter(
        (n) =>
          n.status === 'ready' &&
          Date.parse(n.updated_at) < cutoff &&
          n.image_paths.length > 0
      );
    },

    async findExpiredFailedNotes(retentionDays = 30) {
      const cutoff = Date.now() - retentionDays * 86400_000;
      return [...notes.values()].filter(
        (n) => n.status === 'failed' && Date.parse(n.updated_at) < cutoff
      );
    },
  };
}

export function createInMemoryStorage() {
  const buckets = {
    photos: new Map(),
    notes: new Map(),
  };

  return {
    buckets,

    async pingBuckets() {
      return { photos: true, notes: true };
    },

    async createSignedUploadUrl(bucket, path) {
      return {
        signedUrl: `https://mock-storage.local/upload/${bucket}/${path}`,
        token: 'mock-upload-token',
      };
    },

    async createSignedUrl(bucket, path, expiresIn) {
      return `https://mock-storage.local/download/${bucket}/${path}?exp=${expiresIn}`;
    },

    async uploadBuffer(bucket, path, buffer) {
      buckets[bucket].set(path, Buffer.from(buffer));
    },

    async downloadBuffer(bucket, path) {
      const buf = buckets[bucket].get(path);
      if (!buf) {
        throw new Error(`Object not found: ${bucket}/${path}`);
      }
      return Buffer.from(buf);
    },

    async removeObjects(bucket, paths) {
      for (const p of paths) {
        buckets[bucket].delete(p);
      }
    },
  };
}

export async function makeSampleJpegBuffer(width = 900, height = 1200) {
  // Draw slight gradient/noise so image isn't flat blank
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 3;
      const stripe = ((x + y) % 40) < 20 ? 245 : 40;
      raw[idx] = stripe;
      raw[idx + 1] = stripe;
      raw[idx + 2] = stripe;
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 85 })
    .toBuffer();
}

export function makeTestEnv(overrides = {}) {
  return {
    NODE_ENV: 'test',
    PORT: 0,
    LOG_LEVEL: 'silent',
    CORS_ORIGINS: '',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
    GEMINI_API_KEY_1: 'test-key-1',
    GEMINI_API_KEY_2: 'test-key-2',
    GEMINI_MODEL_VISION: 'gemini-3.8-flash',
    GEMINI_MODEL_TEXT: 'gemini-3.8-flash',
    GEMINI_RPM_PER_KEY: 15,
    AI_CONCURRENCY: 3,
    MAX_PHOTOS_PER_NOTE: 10,
    MAX_PHOTO_MB: 8,
    DAILY_CONVERSIONS: 10,
    DAILY_PHOTOS: 100,
    PHOTO_RETENTION_DAYS: 7,
    SIGNED_URL_TTL_S: 3600,
    DEVICE_RATE_LIMIT_PER_MIN: 1000,
    IP_RATE_LIMIT_PER_MIN: 1000,
    CONVERSION_RATE_LIMIT: 10,
    CONVERSION_RATE_WINDOW: '24 h',
    UPSTASH_REDIS_REST_URL: '',
    UPSTASH_REDIS_REST_TOKEN: '',
    ...overrides,
  };
}
