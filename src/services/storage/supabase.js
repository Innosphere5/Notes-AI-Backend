import { getSupabaseClient } from '../../db/client.js';

export const PHOTOS_BUCKET = 'photos';
export const NOTES_BUCKET = 'notes';

export function createStorageService(supabase = getSupabaseClient()) {
  return {
    async pingBuckets() {
      const { data, error } = await supabase.storage.listBuckets();
      if (error) throw error;
      const names = new Set((data ?? []).map((b) => b.name));
      return {
        photos: names.has(PHOTOS_BUCKET),
        notes: names.has(NOTES_BUCKET),
      };
    },

    async createSignedUploadUrl(bucket, path) {
      const { data, error } = await supabase.storage
        .from(bucket)
        .createSignedUploadUrl(path);
      if (error) throw error;
      return data;
    },

    async createSignedUrl(bucket, path, expiresInSeconds) {
      const { data, error } = await supabase.storage
        .from(bucket)
        .createSignedUrl(path, expiresInSeconds);
      if (error) throw error;
      return data.signedUrl;
    },

    async uploadBuffer(bucket, path, buffer, contentType) {
      const { error } = await supabase.storage
        .from(bucket)
        .upload(path, buffer, {
          contentType,
          upsert: true,
        });
      if (error) throw error;
    },

    async downloadBuffer(bucket, path) {
      const { data, error } = await supabase.storage.from(bucket).download(path);
      if (error) throw error;
      const ab = await data.arrayBuffer();
      return Buffer.from(ab);
    },

    async removeObjects(bucket, paths) {
      if (!paths || paths.length === 0) return;
      const { error } = await supabase.storage.from(bucket).remove(paths);
      if (error) throw error;
    },

    async listPrefix(bucket, prefix) {
      const { data, error } = await supabase.storage
        .from(bucket)
        .list(prefix, { limit: 1000 });
      if (error) throw error;
      return data ?? [];
    },
  };
}
