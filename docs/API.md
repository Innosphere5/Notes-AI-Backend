# NoteDesk Backend API (`v1`)

All endpoints accept and return JSON in `snake_case`.
Authenticated endpoints require:

```
Authorization: Device <device_id>:<device_secret>
```

## Error Response Format

```json
{
  "error": {
    "code": "INVALID_REQUEST | UNAUTHORIZED | NOT_FOUND | QUOTA_EXCEEDED | RATE_LIMITED | AI_UNAVAILABLE | AI_BAD_OUTPUT | NO_TEXT_FOUND | INTERNAL",
    "message": "Human-readable description",
    "request_id": "req-uuid",
    "retry_after_s": 42
  }
}
```

## Endpoints

### Health
- `GET /healthz` -> `200 { status: "ok", time }`
- `GET /readyz` -> `200 | 503 { status: "ready" | "not_ready", checks: { database, storage, ai_keys }, ai: { configuredCount, activeCount, keys[] } }`

### Devices
- `POST /v1/devices` -> `201 { device_id, device_secret }` (no auth; stores `sha256(device_secret)` only)
- `GET /v1/devices/me/quota` -> `200 { conversions, photos, max_conversions, max_photos }`
- `DELETE /v1/devices/me` -> `200 { deleted: true }` (deletes all device rows and files in `photos` and `notes` buckets)

### Topics
- `GET /v1/topics` -> `200 { topics: [{ id, title, subject, created_at, updated_at }] }`
- `POST /v1/topics` `{ title, subject? }` -> `201 { id, title, subject, created_at, updated_at }`
- `PATCH /v1/topics/:id` `{ title?, subject? }` -> `200 { id, title, subject, created_at, updated_at }`
- `DELETE /v1/topics/:id` -> `200 { deleted: true, id }` (notes are preserved with `topic_id = null`)

### Uploads
- `POST /v1/uploads/sign` `{ count (1..20), content_type: "image/jpeg" | "image/png" | "image/webp" }` -> `200 { files: [{ path, signed_url, token }] }`
  - Object paths in bucket `photos` use `{device_id}/{upload_id}/{n}.{ext}`.

### Notes
- `POST /v1/notes` (Header `Idempotency-Key` required)
  - Body: `{ topic_id?, title?, image_paths[], options }`
  - `options`:
    ```json
    {
      "handwriting": "neat | rounded | quick",
      "paper": "ruled | plain | grid",
      "ink": "blue | black",
      "notes_style": "full | summary | key_points",
      "language_hint": "en",
      "header": {
        "subject": "Programming in C",
        "title": "Functions in C",
        "teacher": "Mrs. Kaur",
        "class": "BCA Semester 1",
        "date": "28 Oct 2023"
      }
    }
    ```
  - Returns `202 { note_id, status: "queued" }`. Repeated requests with the same `Idempotency-Key` return the existing note without consuming quota again.
- `GET /v1/notes?topic_id=&cursor=&limit=` -> `200 { items: [{ id, topic_id, title, status, page_count, options, thumbnail_url, created_at }], next_cursor }`
- `GET /v1/notes/:id` -> `200 { id, topic_id, title, status, options, progress: { stage, current, total }, content, content_version, files: { pdf_url, docx_url, page_urls }, flags, error, created_at, updated_at }`
  - `status`: `queued | processing | rendering | ready | failed`
  - `progress.stage`: `preparing | reading | organising | writing | finalising`
- `PATCH /v1/notes/:id/content` `{ base_version, title?, blocks }` -> `202 { note_id, status: "rendering", content_version }` (`409` on `base_version` mismatch; queues re-render without calling AI)
- `POST /v1/notes/:id/render` `{ options }` -> `202 { note_id, status: "rendering" }` (re-renders PDF/DOCX without calling AI)
- `POST /v1/notes/:id/regenerate` -> `202 { note_id, status: "queued" }` (re-runs AI from stored photos; counts against daily quota)
- `DELETE /v1/notes/:id` -> `200 { deleted: true, id }`

### Exports
- `POST /v1/notes/:id/exports` `{ format: "pdf" | "docx" | "png" }`
  - For `pdf` and `docx`: returns `200 { url, expires_at }` (signed URL valid for `SIGNED_URL_TTL_S` seconds).
  - For `png`: returns `501` (`PNG page export is not enabled on this deployment; use pdf or docx`).
  - Note: Hindi and Punjabi script font shaping is deferred to a future release; current bundled handwriting fonts (`Kalam`, `Patrick Hand`, `Caveat`) + `Noto Sans Math` cover Latin scripts and math symbols.

## Frontend Compatibility Notes
- In `src/screens/ConvertOptionsScreen.js`, the third transcription density option (`qa` / "Q&A Sheet") is mapped by `src/api/client.js` to `notes_style: "key_points"`.
