import { NOTES_BUCKET } from './supabase.js';

export async function signNoteFiles(storage, filePaths, ttlSeconds) {
  const result = {
    pdf_url: null,
    docx_url: null,
    page_urls: [],
  };

  if (filePaths?.pdf) {
    result.pdf_url = await storage.createSignedUrl(
      NOTES_BUCKET,
      filePaths.pdf,
      ttlSeconds
    );
  }
  if (filePaths?.docx) {
    result.docx_url = await storage.createSignedUrl(
      NOTES_BUCKET,
      filePaths.docx,
      ttlSeconds
    );
  }
  if (Array.isArray(filePaths?.pages) && filePaths.pages.length > 0) {
    result.page_urls = await Promise.all(
      filePaths.pages.map((p) =>
        storage.createSignedUrl(NOTES_BUCKET, p, ttlSeconds)
      )
    );
  }

  return result;
}
