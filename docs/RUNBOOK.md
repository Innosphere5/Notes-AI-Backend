# NoteDesk Backend & AI Pipeline Runbook

## 1. Architecture Summary
- **`api` process (`node src/server.js`)**: Stateless Fastify HTTP server. Validates requests with Zod, enforces device authentication (`Authorization: Device <id>:<secret>`), rate limits (IP + device), daily quotas, and enqueues jobs in Postgres. Never executes AI calls inside HTTP handlers.
- **`worker` process (`node src/worker.js`)**: Claims jobs atomically using Postgres `claim_job()` (`FOR UPDATE SKIP LOCKED`) with 300s leases and 60s heartbeats. Runs sharp preprocessing, Stage A vision transcription (persisted per page in `notes.pages_json`), Stage B composition, Zod/semantic validation + repair, deterministic PDF/DOCX rendering, and hourly storage cleanup.

## 2. Initial Supabase Setup
1. Open the Supabase SQL Editor for your project and run `migrations/001_init.sql`.
   - Creates `devices`, `topics`, `notes`, `jobs`, `ai_calls`, `daily_usage`.
   - Creates `set_updated_at()`, `claim_job()`, `reserve_daily_quota()`, and `refund_daily_quota()`.
   - Enables RLS with zero public policies so the `anon` / publishable key cannot read or write any table.
   - Creates private Storage buckets `photos` and `notes` (10 MB limit, public access disabled).

## 3. Environment & Secrets
Copy `.env.example` to `.env` (never commit `.env`) and populate:
- `SUPABASE_URL` & `SUPABASE_SERVICE_ROLE_KEY` (backend only; never ship to the mobile app).
- `GEMINI_API_KEY_1` & `GEMINI_API_KEY_2` from **two separate Google Cloud projects** so rate limits (`429`) are isolated per project.
- `GEMINI_MODEL_VISION` & `GEMINI_MODEL_TEXT` (e.g., `gemini-3.8-flash`).

## 4. Scaling & Failure Recovery
- **Scale horizontally**: Run multiple `api` and `worker` containers (`docker compose up -d --scale worker=3`). `FOR UPDATE SKIP LOCKED` prevents duplicate job execution.
- **Rate limits (`429`)**: A single key switches immediately to the backup key and enters exponential cooldown (`60s` -> `15m`). If both keys are cooling down, the job is released back to the queue with `run_after` set to the earliest cooldown end without incrementing `attempts`.
- **Expired leases**: If a worker crashes mid-job, `claim_job()` automatically recovers `running` jobs whose `locked_until < now()`. Stage A skips pages already saved in `notes.pages_json`.
- **Quota refund**: If a generation fails permanently with `AI_UNAVAILABLE` after `max_attempts` (5), `daily_usage` is automatically refunded.

## 5. Verification Commands
```bash
cd backend
npm test
```
