import { getSupabaseClient } from './client.js';

export function createDatabaseRepo(supabase = getSupabaseClient()) {
  return {
    async ping() {
      const { error } = await supabase.from('devices').select('id').limit(1);
      if (error) throw error;
    },

    async createDevice(secretHash) {
      const { data, error } = await supabase
        .from('devices')
        .insert({ secret_hash: secretHash })
        .select('id, created_at')
        .single();
      if (error) throw error;
      return data;
    },

    async getDeviceById(deviceId) {
      const { data, error } = await supabase
        .from('devices')
        .select('id, secret_hash, owner_id, created_at, last_seen_at')
        .eq('id', deviceId)
        .maybeSingle();
      if (error) throw error;
      return data;
    },

    async touchDeviceLastSeen(deviceId) {
      const { error } = await supabase
        .from('devices')
        .update({ last_seen_at: new Date().toISOString() })
        .eq('id', deviceId);
      if (error) throw error;
    },

    async deleteDevice(deviceId) {
      const { error } = await supabase.from('devices').delete().eq('id', deviceId);
      if (error) throw error;
    },

    async listTopics(deviceId) {
      const { data, error } = await supabase
        .from('topics')
        .select('id, title, subject, created_at, updated_at')
        .eq('device_id', deviceId)
        .order('updated_at', { ascending: false });
      if (error) throw error;
      return data ?? [];
    },

    async getTopicById(deviceId, topicId) {
      const { data, error } = await supabase
        .from('topics')
        .select('id, device_id, title, subject, created_at, updated_at')
        .eq('device_id', deviceId)
        .eq('id', topicId)
        .maybeSingle();
      if (error) throw error;
      return data;
    },

    async createTopic(deviceId, { title, subject }) {
      const { data, error } = await supabase
        .from('topics')
        .insert({
          device_id: deviceId,
          title,
          subject: subject ?? null,
        })
        .select('id, title, subject, created_at, updated_at')
        .single();
      if (error) throw error;
      return data;
    },

    async updateTopic(deviceId, topicId, { title, subject }) {
      const patch = {};
      if (title !== undefined) patch.title = title;
      if (subject !== undefined) patch.subject = subject;
      const { data, error } = await supabase
        .from('topics')
        .update(patch)
        .eq('device_id', deviceId)
        .eq('id', topicId)
        .select('id, title, subject, created_at, updated_at')
        .maybeSingle();
      if (error) throw error;
      return data;
    },

    async deleteTopic(deviceId, topicId) {
      const { data, error } = await supabase
        .from('topics')
        .delete()
        .eq('device_id', deviceId)
        .eq('id', topicId)
        .select('id')
        .maybeSingle();
      if (error) throw error;
      return data;
    },

    async getNoteByIdempotencyKey(deviceId, idempotencyKey) {
      const { data, error } = await supabase
        .from('notes')
        .select('*')
        .eq('device_id', deviceId)
        .eq('idempotency_key', idempotencyKey)
        .maybeSingle();
      if (error) throw error;
      return data;
    },

    async createNote({
      deviceId,
      topicId,
      title,
      options,
      imagePaths,
      idempotencyKey,
    }) {
      const { data, error } = await supabase
        .from('notes')
        .insert({
          device_id: deviceId,
          topic_id: topicId ?? null,
          title: title ?? '',
          status: 'queued',
          stage: 'preparing',
          progress_current: 0,
          progress_total: imagePaths.length,
          options,
          image_paths: imagePaths,
          idempotency_key: idempotencyKey ?? null,
        })
        .select('*')
        .single();
      if (error) throw error;
      return data;
    },

    async listNotes(deviceId, { topicId, cursor, limit = 20 }) {
      let query = supabase
        .from('notes')
        .select('id, topic_id, title, status, options, image_paths, file_paths, content_json, created_at, updated_at')
        .eq('device_id', deviceId)
        .order('created_at', { ascending: false })
        .limit(limit + 1);

      if (topicId) {
        query = query.eq('topic_id', topicId);
      }
      if (cursor) {
        query = query.lt('created_at', cursor);
      }

      const { data, error } = await query;
      if (error) throw error;
      const rows = data ?? [];
      const hasMore = rows.length > limit;
      const items = hasMore ? rows.slice(0, limit) : rows;
      const nextCursor = hasMore ? items[items.length - 1]?.created_at ?? null : null;
      return { items, nextCursor };
    },

    async getNoteById(deviceId, noteId) {
      const { data, error } = await supabase
        .from('notes')
        .select('*')
        .eq('device_id', deviceId)
        .eq('id', noteId)
        .maybeSingle();
      if (error) throw error;
      return data;
    },

    async getNoteByIdInternal(noteId) {
      const { data, error } = await supabase
        .from('notes')
        .select('*')
        .eq('id', noteId)
        .maybeSingle();
      if (error) throw error;
      return data;
    },

    async listNoteIdsByDevice(deviceId) {
      const { data, error } = await supabase
        .from('notes')
        .select('id, image_paths, file_paths')
        .eq('device_id', deviceId);
      if (error) throw error;
      return data ?? [];
    },

    async updateNoteProgress(noteId, patch) {
      const { data, error } = await supabase
        .from('notes')
        .update(patch)
        .eq('id', noteId)
        .select('*')
        .single();
      if (error) throw error;
      return data;
    },

    async updateNoteContentOptimistic(deviceId, noteId, baseVersion, nextContentJson, nextTitle) {
      const { data, error } = await supabase
        .from('notes')
        .update({
          content_json: nextContentJson,
          content_version: baseVersion + 1,
          title: nextTitle ?? nextContentJson.title,
          flags: nextContentJson.flags ?? [],
          status: 'rendering',
          stage: 'writing',
          error_code: null,
          error_message: null,
        })
        .eq('device_id', deviceId)
        .eq('id', noteId)
        .eq('content_version', baseVersion)
        .select('*')
        .maybeSingle();
      if (error) throw error;
      return data;
    },

    async deleteNote(deviceId, noteId) {
      const { data, error } = await supabase
        .from('notes')
        .delete()
        .eq('device_id', deviceId)
        .eq('id', noteId)
        .select('id, image_paths, file_paths, content_version')
        .maybeSingle();
      if (error) throw error;
      return data;
    },

    async enqueueJob({ noteId, kind = 'generate', runAfter = new Date().toISOString() }) {
      const { data, error } = await supabase
        .from('jobs')
        .insert({
          note_id: noteId,
          kind,
          status: 'queued',
          run_after: runAfter,
        })
        .select('*')
        .single();
      if (error) throw error;
      return data;
    },

    async claimJob(workerId, leaseSeconds = 300) {
      const { data, error } = await supabase.rpc('claim_job', {
        worker: workerId,
        lease_seconds: leaseSeconds,
      });
      if (error) throw error;
      if (Array.isArray(data)) {
        return data[0] ?? null;
      }
      return data ?? null;
    },

    async heartbeatJob(jobId, workerId, leaseSeconds = 300) {
      const lockedUntil = new Date(Date.now() + leaseSeconds * 1000).toISOString();
      const { error } = await supabase
        .from('jobs')
        .update({ locked_until: lockedUntil })
        .eq('id', jobId)
        .eq('locked_by', workerId)
        .eq('status', 'running');
      if (error) throw error;
    },

    async completeJob(jobId) {
      const { error } = await supabase
        .from('jobs')
        .update({ status: 'done', locked_by: null, locked_until: null })
        .eq('id', jobId);
      if (error) throw error;
    },

    async releaseJobForRetry(jobId, { runAfter, lastError, decrementAttempt = false, currentAttempts }) {
      const patch = {
        status: 'queued',
        run_after: runAfter,
        locked_by: null,
        locked_until: null,
        last_error: lastError ?? null,
      };
      if (decrementAttempt && typeof currentAttempts === 'number') {
        patch.attempts = Math.max(0, currentAttempts - 1);
      }
      const { error } = await supabase.from('jobs').update(patch).eq('id', jobId);
      if (error) throw error;
    },

    async failJob(jobId, lastError) {
      const { error } = await supabase
        .from('jobs')
        .update({
          status: 'failed',
          locked_by: null,
          locked_until: null,
          last_error: lastError ?? null,
        })
        .eq('id', jobId);
      if (error) throw error;
    },

    async recordAiCall(entry) {
      const { error } = await supabase.from('ai_calls').insert({
        note_id: entry.noteId ?? null,
        stage: entry.stage,
        key_alias: entry.keyAlias,
        model: entry.model,
        status: entry.status,
        http_status: entry.httpStatus ?? null,
        latency_ms: entry.latencyMs ?? null,
        input_tokens: entry.inputTokens ?? null,
        output_tokens: entry.outputTokens ?? null,
        error: entry.error ?? null,
      });
      if (error) throw error;
    },

    async reserveDailyQuota(deviceId, photoCount, maxConversions, maxPhotos) {
      const { data, error } = await supabase.rpc('reserve_daily_quota', {
        p_device_id: deviceId,
        p_photo_count: photoCount,
        p_max_conversions: maxConversions,
        p_max_photos: maxPhotos,
      });
      if (error) throw error;
      return Boolean(data);
    },

    async refundDailyQuota(deviceId, photoCount) {
      const { error } = await supabase.rpc('refund_daily_quota', {
        p_device_id: deviceId,
        p_photo_count: photoCount,
      });
      if (error) throw error;
    },

    async getDailyUsage(deviceId) {
      const today = new Date().toISOString().slice(0, 10);
      const { data, error } = await supabase
        .from('daily_usage')
        .select('conversions, photos')
        .eq('device_id', deviceId)
        .eq('day', today)
        .maybeSingle();
      if (error) throw error;
      return data ?? { conversions: 0, photos: 0 };
    },

    async findExpiredPhotoCleanupNotes(retentionDays) {
      const cutoff = new Date(
        Date.now() - retentionDays * 24 * 60 * 60 * 1000
      ).toISOString();
      const { data, error } = await supabase
        .from('notes')
        .select('id, device_id, image_paths')
        .eq('status', 'ready')
        .lt('updated_at', cutoff)
        .limit(50);
      if (error) throw error;
      return (data ?? []).filter((n) => Array.isArray(n.image_paths) && n.image_paths.length > 0);
    },

    async findExpiredFailedNotes(retentionDays = 30) {
      const cutoff = new Date(
        Date.now() - retentionDays * 24 * 60 * 60 * 1000
      ).toISOString();
      const { data, error } = await supabase
        .from('notes')
        .select('id, device_id, image_paths, file_paths')
        .eq('status', 'failed')
        .lt('updated_at', cutoff)
        .limit(50);
      if (error) throw error;
      return data ?? [];
    },
  };
}
