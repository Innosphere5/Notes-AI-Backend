<div align="center">
  <h1>NoteDesk Backend (Notes AI API &amp; Pipeline)</h1>
  <p><strong>Stateless Fastify v5 API, Postgres-backed job queue, two-stage Gemini AI pipeline, and deterministic handwritten PDF/DOCX rendering engine.</strong></p>

  <p>
    <img src="https://img.shields.io/badge/Node.js-%3E%3D20.0-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node.js" />
    <img src="https://img.shields.io/badge/Fastify-5.6-000000?style=for-the-badge&logo=fastify&logoColor=white" alt="Fastify" />
    <img src="https://img.shields.io/badge/Supabase-Postgres_%26_Storage-3ECF8E?style=for-the-badge&logo=supabase&logoColor=white" alt="Supabase" />
    <img src="https://img.shields.io/badge/Google_Gemini-@google/genai-4285F4?style=for-the-badge&logo=googlegemini&logoColor=white" alt="Google Gemini" />
    <img src="https://img.shields.io/badge/Upstash-Redis_%26_Ratelimit-00E9A3?style=for-the-badge&logo=redis&logoColor=111" alt="Upstash Redis" />
    <img src="https://img.shields.io/badge/Vercel-Serverless-000000?style=for-the-badge&logo=vercel&logoColor=white" alt="Vercel" />
    <img src="https://img.shields.io/badge/Docker-Compose-2496ED?style=for-the-badge&logo=docker&logoColor=white" alt="Docker" />
  </p>
</div>

---

## Overview

The **NoteDesk Backend** powers the Notes AI mobile application. It separates fast HTTP request handling from CPU/AI-intensive conversion work: the Fastify API validates requests, enforces device auth, rate limits, and daily quotas, and enqueues conversion/render jobs in Postgres, while workers execute Sharp image preprocessing, two-stage Gemini OCR & note composition, and deterministic PDF/DOCX/HTML generation.

It supports **two deployment topologies** out of the box:
- **Container / Multi-Process (`Docker Compose` or `node src/devRunner.js`)**: Dedicated `api` (`src/server.js`) and horizontally scalable `worker` (`src/worker.js`) processes.
- **Serverless (`Vercel` via `@vercel/fastify`)**: Zero-config Fastify entrypoint (`src/app.js`) that drains queued jobs asynchronously inside Vercel's `waitUntil` request context.

---

## Tech Stack

| Layer | Technology | Purpose |
|---|---|---|
| **Runtime & HTTP** | ![Node.js](https://img.shields.io/badge/Node.js-ESM_%3E%3D20-339933?style=flat-square&logo=nodedotjs&logoColor=white) ![Fastify](https://img.shields.io/badge/Fastify-5.6-000000?style=flat-square&logo=fastify&logoColor=white) | ESM server with `@fastify/cors` and `@fastify/helmet` |
| **Validation & Logging** | ![Zod](https://img.shields.io/badge/Zod-3.25-3E67B1?style=flat-square&logo=zod&logoColor=white) ![Pino](https://img.shields.io/badge/Pino-9.10-687634?style=flat-square&logo=json&logoColor=white) | Request/AI schema validation & redacted structured JSON logging |
| **Database & Storage** | ![Supabase](https://img.shields.io/badge/Supabase-2.81-3ECF8E?style=flat-square&logo=supabase&logoColor=white) ![PostgreSQL](https://img.shields.io/badge/PostgreSQL-RPC_%26_RLS-4169E1?style=flat-square&logo=postgresql&logoColor=white) | Relational state, `FOR UPDATE SKIP LOCKED` job queue & private buckets (`photos`, `notes`) |
| **Cache & Rate Limit** | ![Upstash](https://img.shields.io/badge/Upstash_Redis-1.41-00E9A3?style=flat-square&logo=redis&logoColor=111) | Distributed sliding-window rate limiting & versioned response/AI cache (with in-memory fallback) |
| **AI Vision & Text** | ![Gemini](https://img.shields.io/badge/Google_GenAI-1.30-4285F4?style=flat-square&logo=googlegemini&logoColor=white) | Two-stage textbook transcription & composition with multi-key failover pool |
| **Image & Document Engine** | ![Sharp](https://img.shields.io/badge/Sharp-0.34-99CC00?style=flat-square&logo=sharp&logoColor=111) ![pdf-lib](https://img.shields.io/badge/pdf--lib_%2B_fontkit-1.17-EC1C24?style=flat-square&logo=adobeacrobatreader&logoColor=white) ![DOCX](https://img.shields.io/badge/docx_%2B_mammoth-9.5-2B579A?style=flat-square&logo=microsoftword&logoColor=white) | Photo normalization, deterministic PDF/DOCX generation & HTML preview |
| **Testing & Infra** | ![Vitest](https://img.shields.io/badge/Vitest-3.2-6E9F18?style=flat-square&logo=vitest&logoColor=white) ![Docker](https://img.shields.io/badge/Docker-Alpine-2496ED?style=flat-square&logo=docker&logoColor=white) ![Vercel](https://img.shields.io/badge/Vercel-Fluid_Compute-000000?style=flat-square&logo=vercel&logoColor=white) | Unit, integration, load tests & cloud/container deployment |

---

## System Design

### High-Level Architecture

```mermaid
flowchart TB
    Client["Mobile / Web Client"]
    API["Fastify API (src/app.js · src/server.js)"]
    Redis["Upstash Redis (Rate Limits & Versioned Cache)"]
    PG["Supabase Postgres (Tables + RPC Queue & Quotas)"]
    Bucket["Supabase Storage (Private photos & notes buckets)"]
    Worker["Worker (src/worker.js loop OR Vercel waitUntil)"]
    Pool["GeminiKeyPool (RPM Token Bucket + Failover)"]
    StageA["Stage A: Sharp + Vision OCR"]
    StageB["Stage B: Chunked Composition + Repair"]
    Render["Deterministic Renderer (pdf-lib + docx + htmlPreview)"]

    Client -->|"HTTPS JSON (Device Auth)"| API
    Client -->|"Direct PUT (Signed Upload URL)"| Bucket
    API --> Redis
    API --> PG
    API -->|"Signed URLs"| Bucket
    API -.->|"Serverless waitUntil"| Worker
    PG -->|"claim_job() FOR UPDATE SKIP LOCKED"| Worker
    Worker --> Bucket
    Worker --> StageA --> Pool
    StageA --> StageB --> Pool
    StageB --> Render
    Render -->|"Upload PDF & DOCX"| Bucket
    Worker -->|"Progress & status=ready"| PG
    Worker -->|"Invalidate cache"| Redis
```

### 1. Request Lifecycle & Job Queue (`Postgres RPC`)

- **Zero AI work in HTTP handlers**: `POST /v1/notes`, `PATCH /v1/notes/:id/content`, `POST /v1/notes/:id/render`, and `POST /v1/notes/:id/regenerate` validate input with Zod, reserve quotas/rate-limits, insert a row into `jobs`, and return `202 Accepted` immediately.
- **Idempotency**: `POST /v1/notes` requires an `Idempotency-Key` header scoped by `(device_id, idempotency_key)` so retries return the existing `note_id` without double-charging daily quota.
- **Atomic Worker Claim & Lease Recovery**: `claim_job(worker, lease_seconds)` in `migrations/001_init.sql` uses `FOR UPDATE SKIP LOCKED` to distribute jobs across multiple worker replicas without duplicate execution and automatically reclaims `running` jobs whose `locked_until < now()`. Workers renew leases every `60s` via `heartbeatJob`.

### 2. Two-Stage AI Pipeline

1. **Stage A — Preprocessing & Page Extraction (`src/services/ai/stageA.js`)**:
   - Downloads raw photos from the private `photos` bucket and validates magic bytes (`JPEG`, `PNG`, `WebP`) in `preprocess.js`.
   - Uses `sharp` to auto-orient, check resolution/blankness warnings, resize within `1600x1600`, and re-encode to JPEG.
   - Runs up to `AI_CONCURRENCY` pages concurrently (capped at 6), persisting each page incrementally into `notes.pages_json` (so crashed/reclaimed jobs skip already-extracted pages) and caching results in Redis by SHA-256 hash of the processed image + model + language hint.
2. **Stage B — Composition & Validation (`src/services/ai/stageB.js`)**:
   - Processes usable pages in chunks of `6` with `carry_over` heading/list continuity; automatically splits chunks on `MAX_TOKENS`.
   - Enforces structured JSON output (`schemas.js`) and runs Zod + semantic validation with automatic LLM repair (`validate.js`), preserving a strict *no-solve* rule so textbook questions are transcribed rather than solved.

### 3. Gemini Key Pool & Fault Tolerance (`src/services/ai/keyPool.js`)

- Supports up to 10 numbered keys (`GEMINI_API_KEY_1..10`) plus comma-separated `GEMINI_API_KEYS`, deduplicated at startup.
- Selects the least-recently-used healthy key governed by a per-key RPM token bucket (`GEMINI_RPM_PER_KEY`) and concurrency semaphore (`AI_CONCURRENCY`).
- **429 / Quota spikes**: Immediately fails over to another key and places the throttled key into exponential cooldown (`60s` up to `900s`). If all keys are cooling down, `handleGenerateJob` releases the job back to Postgres (`run_after` set to earliest cooldown end) without burning `attempts`.
- **401 / 403**: Disables the invalid key for the process lifetime and fails over.
- **Permanent failure**: Refunds `daily_usage` via `refund_daily_quota` when `AI_UNAVAILABLE` exhausts `max_attempts` (5).

### 4. Deterministic Rendering Engine (`src/services/render/`)

- **`layout.js` + `pdf.js`**: Computes deterministic page wrapping, superscripts/subscripts, code blocks, ruled/plain/grid backgrounds, and red register margins using `pdf-lib` + `@pdf-lib/fontkit`.
- **Bundled Fonts (`assets/fonts/`)**: `Kalam` (`neat`), `Patrick Hand` (`rounded`), `Caveat` (`quick`), `JetBrains Mono` (`mono`), and `Noto Sans Math` (`math` glyph fallback).
- **`docx.js` & `htmlPreview.js`**: Builds styled `.docx` files via `docx` and generates HTML previews for both PDF layout and `.docx` content (via `mammoth`).
- **Retention Cleanup (`runCleanupSweep`)**: Prunes source photos after `PHOTO_RETENTION_DAYS` (default `7`) and expired failed notes after `30` days.

### 5. Database Schema & Security Model (`migrations/001_init.sql`)

- **Tables**: `devices`, `topics`, `notes`, `jobs`, `ai_calls`, `daily_usage`.
- **Device Auth (`src/plugins/deviceAuth.js`)**: Clients register once (`POST /v1/devices`) and receive `{ device_id, device_secret }`. Only `sha256(device_secret)` is stored in `devices.secret_hash`; verification uses `crypto.timingSafeEqual` and caches auth lookups in Redis (`300s`).
- **Row-Level Security & Storage**: RLS is enabled on all tables with zero public policies (`anon` and `authenticated` privileges revoked); `photos` and `notes` buckets are private (`10 MB` limit) and accessed exclusively via short-lived signed URLs.

### 6. Caching & Rate Limiting

- **Upstash Redis (`rateLimit.js`, `redisCache.js`)**: Enforces sliding-window limits per IP (`240/min`), per device (`120/min`), and per conversion window (`10 / 24 h`), and caches device auth, topics, versioned notes lists, note details, previews, and AI Stage A/B outputs. Automatically falls back to in-memory stores if Upstash env vars are omitted or unreachable.

---

## API Overview

Full request/response contracts are documented in [`docs/API.md`](./docs/API.md).

| Group | Endpoints | Description |
|---|---|---|
| **Health** | `GET /`, `GET /healthz`, `GET /readyz` | Liveness and deep readiness checks (DB, Storage buckets, AI key pool) |
| **Devices** | `POST /v1/devices`, `GET /v1/devices/me/quota`, `DELETE /v1/devices/me` | Device registration, quota inspection, full account/file erasure |
| **Topics** | `GET /v1/topics`, `POST /v1/topics`, `PATCH /v1/topics/:id`, `DELETE /v1/topics/:id` | Notebook folder/topic management |
| **Uploads** | `POST /v1/uploads/sign` | Generate signed PUT upload URLs in `photos` bucket |
| **Notes** | `POST /v1/notes`, `GET /v1/notes`, `GET /v1/notes/:id`, `PATCH /v1/notes/:id/content`, `POST /v1/notes/:id/render`, `POST /v1/notes/:id/regenerate`, `DELETE /v1/notes/:id` | Note creation, polling, optimistic-concurrency block editing, re-rendering, regeneration |
| **Preview & Export** | `GET /v1/notes/:id/preview`, `POST /v1/notes/:id/exports` | HTML preview + signed PDF/DOCX download URLs |

---

## Project Structure

```text
backend/
├── migrations/
│   ├── 001_init.sql              # Schema, triggers, RPCs, RLS & private Storage buckets
│   └── 002_grants.sql
├── docs/
│   ├── API.md                    # Endpoint contracts & error codes
│   ├── FRONTEND_CONTRACT.md      # Mobile integration mapping
│   └── RUNBOOK.md                # Operations & failure recovery guide
├── src/
│   ├── app.js                    # Fastify app builder + Vercel serverless default handler
│   ├── server.js                 # Standalone HTTP server entrypoint
│   ├── worker.js                 # Standalone polling worker entrypoint
│   ├── devRunner.js              # Local dual-process launcher (API + worker)
│   ├── config/env.js             # Zod environment validation & key loader
│   ├── db/                       # Supabase client & repository queries/RPC wrappers
│   ├── lib/                      # AppError, SHA-256 helpers, Pino logger
│   ├── plugins/                  # Device auth, rate limiting, request ID, error handler
│   ├── routes/                   # health, devices, topics, uploads, notes, exports
│   └── services/
│       ├── ai/                   # gemini, keyPool, preprocess, prompts, schemas, stageA/B, validate
│       ├── cache/                # Upstash Redis + in-memory cache service
│       ├── jobs/                 # queue loop, drainPendingJobs & job handlers
│       ├── render/               # layout, pdf, docx, htmlPreview, fonts + .ttf assets
│       ├── storage/              # Supabase storage & signed URL helpers
│       └── quota.js              # Daily quota reservation & refund service
├── tests/
│   ├── unit/                     # validate, keyPool, rateLimit, cache, render
│   ├── integration/              # api, pipeline, load (50 concurrent jobs), vercelHandler
│   └── helpers/mockBackend.js    # In-memory DB, storage & mock Gemini harnesses
├── Dockerfile
└── docker-compose.yml
```

---

## Environment Variables

Copy `.env.example` to `.env` (never commit `.env`):

| Variable | Default | Required | Description |
|---|---|---|---|
| `NODE_ENV` | `development` | No | `development`, `test`, or `production` |
| `PORT` | `8080` | No | HTTP listen port for standalone `server.js` |
| `LOG_LEVEL` | `info` | No | Pino log level (`fatal`..`trace`, `silent`) |
| `CORS_ORIGINS` | `""` | No | Comma-separated allowed origins (reflects origin if empty) |
| `SUPABASE_URL` | `""` | Prod | Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | `""` | Prod | Supabase service role key (backend only) |
| `GEMINI_API_KEY_1`..`10` / `GEMINI_API_KEYS` | `""` | Yes (AI) | Gemini API keys (prefer separate GCP projects for isolated `429` limits) |
| `GEMINI_MODEL_VISION` / `GEMINI_MODEL_TEXT` | `gemini-3-flash-preview` | No | Gemini model IDs for Stage A & Stage B |
| `GEMINI_RPM_PER_KEY` / `AI_CONCURRENCY` | `15` / `5` | No | Per-key RPM bucket and concurrent AI calls (`1..20`) |
| `MAX_PHOTOS_PER_NOTE` / `MAX_PHOTO_MB` | `10` / `8` | No | Upload batch & per-image size limits |
| `DAILY_CONVERSIONS` / `DAILY_PHOTOS` | `10` / `100` | No | Daily per-device quotas |
| `PHOTO_RETENTION_DAYS` / `SIGNED_URL_TTL_S` | `7` / `3600` | No | Photo cleanup retention & signed URL TTL |
| `DEVICE_RATE_LIMIT_PER_MIN` / `IP_RATE_LIMIT_PER_MIN` | `120` / `240` | No | Per-minute API rate limits |
| `CONVERSION_RATE_LIMIT` / `CONVERSION_RATE_WINDOW` | `10` / `24 h` | No | Sliding conversion rate limit |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | `""` | No | Enables distributed Redis cache & rate limits |

---

## Setup & Local Development

### 1. Database Setup

Run `migrations/001_init.sql` (and `migrations/002_grants.sql` if needed) in the **Supabase SQL Editor** to create tables, triggers, RPC functions, RLS policies, and the private `photos` and `notes` storage buckets.

### 2. Install & Start

```bash
npm install
cp .env.example .env
# Populate SUPABASE_* and GEMINI_API_KEY_* in .env

# Start API + worker together
npm run dev

# Or run API and worker separately
npm run dev:api
npm run dev:worker
```

### 3. Run Tests

```bash
npm test
```

Runs all Vitest unit, API contract, pipeline, Vercel handler, and 50-job dual-worker concurrency load tests (`9` test files, `25` tests) using in-memory mocks.

---

## Deployment

### Docker Compose (`api` + `worker` replicas)

```bash
docker compose up -d --build
# Scale workers horizontally
docker compose up -d --scale worker=3
```

### Vercel (`@vercel/fastify`)

- Vercel auto-detects Fastify via `src/app.js` (default exported handler) with zero `vercel.json` overrides required.
- Static `new URL('./assets/fonts/...', import.meta.url)` references in `src/services/render/fonts.js` ensure all `.ttf` fonts are bundled automatically.
- Queued jobs are drained asynchronously inside Vercel's `waitUntil` request context (`triggerWorker` in `src/app.js`).
- Configure all required production environment variables in **Vercel Project Settings → Environment Variables** (`NODE_ENV=production` requires `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`).
