create extension if not exists pgcrypto;

create table if not exists devices (
  id uuid primary key default gen_random_uuid(),
  secret_hash text not null,
  owner_id uuid null,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);

create table if not exists topics (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references devices(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 120),
  subject text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists topics_device_updated_idx on topics (device_id, updated_at desc);

do $$ begin
  create type note_status as enum ('queued','processing','rendering','ready','failed');
exception
  when duplicate_object then null;
end $$;

create table if not exists notes (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references devices(id) on delete cascade,
  topic_id uuid references topics(id) on delete set null,
  title text not null default '',
  status note_status not null default 'queued',
  stage text,
  progress_current int not null default 0,
  progress_total int not null default 0,
  options jsonb not null,
  image_paths text[] not null,
  pages_json jsonb,                         -- Stage A output, saved per page
  content_json jsonb,                       -- final Note JSON (schema_version 1.0)
  content_version int not null default 1,
  flags jsonb not null default '[]',
  file_paths jsonb not null default '{}',   -- { pdf, docx, pages: [] }
  error_code text,
  error_message text,
  idempotency_key text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (device_id, idempotency_key)
);
create index if not exists notes_device_topic_created_idx on notes (device_id, topic_id, created_at desc);

create table if not exists jobs (
  id uuid primary key default gen_random_uuid(),
  note_id uuid not null references notes(id) on delete cascade,
  kind text not null check (kind in ('generate','render','cleanup')),
  status text not null default 'queued' check (status in ('queued','running','done','failed')),
  attempts int not null default 0,
  max_attempts int not null default 5,
  run_after timestamptz not null default now(),
  locked_by text,
  locked_until timestamptz,
  last_error text,
  created_at timestamptz not null default now()
);
create index if not exists jobs_status_run_after_idx on jobs (status, run_after);

create table if not exists ai_calls (
  id bigint generated always as identity primary key,
  note_id uuid references notes(id) on delete cascade,
  stage text not null,
  key_alias text not null,
  model text not null,
  status text not null,
  http_status int,
  latency_ms int,
  input_tokens int,
  output_tokens int,
  error text,
  created_at timestamptz not null default now()
);

create table if not exists daily_usage (
  device_id uuid references devices(id) on delete cascade,
  day date not null default current_date,
  conversions int not null default 0,
  photos int not null default 0,
  primary key (device_id, day)
);

-- updated_at trigger function
create or replace function set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists topics_set_updated_at on topics;
create trigger topics_set_updated_at
before update on topics
for each row execute function set_updated_at();

drop trigger if exists notes_set_updated_at on notes;
create trigger notes_set_updated_at
before update on notes
for each row execute function set_updated_at();

-- safe job claim for many workers; also recovers jobs whose lease expired
create or replace function claim_job(worker text, lease_seconds int default 300)
returns setof jobs language sql as $$
  update jobs set status = 'running', attempts = attempts + 1,
         locked_by = worker, locked_until = now() + make_interval(secs => lease_seconds)
  where id = (select id from jobs
              where (status = 'queued' and run_after <= now())
                 or (status = 'running' and locked_until < now())
              order by run_after for update skip locked limit 1)
  returning *;
$$;

-- atomic quota reservation RPC for POST /v1/notes and POST /v1/notes/:id/regenerate
create or replace function reserve_daily_quota(
  p_device_id uuid,
  p_photo_count int,
  p_max_conversions int,
  p_max_photos int
)
returns boolean language plpgsql as $$
declare
  v_conv int;
  v_photos int;
begin
  insert into daily_usage (device_id, day, conversions, photos)
  values (p_device_id, current_date, 0, 0)
  on conflict (device_id, day) do nothing;

  select conversions, photos into v_conv, v_photos
  from daily_usage
  where device_id = p_device_id and day = current_date
  for update;

  if v_conv + 1 > p_max_conversions or v_photos + p_photo_count > p_max_photos then
    return false;
  end if;

  update daily_usage
  set conversions = conversions + 1,
      photos = photos + p_photo_count
  where device_id = p_device_id and day = current_date;

  return true;
end;
$$;

create or replace function refund_daily_quota(
  p_device_id uuid,
  p_photo_count int
)
returns void language plpgsql as $$
begin
  update daily_usage
  set conversions = greatest(0, conversions - 1),
      photos = greatest(0, photos - p_photo_count)
  where device_id = p_device_id and day = current_date;
end;
$$;

-- the service role bypasses RLS; no policies means the public anon key sees nothing
alter table devices enable row level security;
alter table topics enable row level security;
alter table notes enable row level security;
alter table jobs enable row level security;
alter table ai_calls enable row level security;
alter table daily_usage enable row level security;

grant usage on schema public to service_role;
grant all privileges on all tables in schema public to service_role;
grant all privileges on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;
revoke all on all tables in schema public from anon, authenticated;

-- Private Storage buckets (10 MB limit, no public access)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('photos', 'photos', false, 10485760, array['image/jpeg','image/png','image/webp']),
  ('notes', 'notes', false, 10485760, array['application/pdf','application/vnd.openxmlformats-officedocument.wordprocessingml.document','image/png'])
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

