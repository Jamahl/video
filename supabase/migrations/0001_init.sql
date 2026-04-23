-- VideoCursor prototype initial schema (DB-1, DB-2).
-- Frozen at SETUP-3. Source of truth: PRD §7 plus KARD extensions for scene graphs, LoRA cache, and eval.
-- Single-tenant prototype: no auth, no users table, no owner_id.

-- Required for random UUID defaults
create extension if not exists "pgcrypto";

-- ---------- Projects ----------
create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now(),
  archived_at timestamptz
);

create index if not exists projects_created_at_idx on public.projects (created_at desc);

-- ---------- Videos ----------
create table if not exists public.videos (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  parent_id uuid references public.videos (id) on delete set null,
  source_type text not null check (source_type in ('upload', 'generated', 'derived')),
  prompt text,
  video_url text,
  thumb_url text,
  storage_key text,
  duration_s numeric,
  aspect_ratio text,
  shot_metadata_json jsonb not null default '{}'::jsonb,
  subject_lora_url text,
  created_at timestamptz not null default now()
);

create index if not exists videos_project_idx on public.videos (project_id, created_at desc);
create index if not exists videos_parent_idx on public.videos (parent_id);

-- ---------- Masks ----------
create table if not exists public.masks (
  id uuid primary key default gen_random_uuid(),
  video_id uuid not null references public.videos (id) on delete cascade,
  object_description text not null,
  prompt_hash text not null,
  sam2_output_url text,
  quality_score numeric,
  coverage_frames integer,
  source text not null default 'text' check (source in ('text', 'point')),
  created_at timestamptz not null default now()
);

create index if not exists masks_lookup_idx on public.masks (video_id, prompt_hash);

-- ---------- Scene graphs (Stage 3.5) ----------
create table if not exists public.scene_graphs (
  id uuid primary key default gen_random_uuid(),
  video_id uuid not null references public.videos (id) on delete cascade,
  depth_map_url text,
  camera_json jsonb not null default '{}'::jsonb,
  ground_plane_json jsonb not null default '{}'::jsonb,
  lighting_json jsonb not null default '{}'::jsonb,
  recommended_placement_json jsonb,
  created_at timestamptz not null default now()
);

create index if not exists scene_graphs_video_idx on public.scene_graphs (video_id);

-- ---------- LoRA cache ----------
create table if not exists public.loras (
  id uuid primary key default gen_random_uuid(),
  video_id uuid not null references public.videos (id) on delete cascade,
  subject_description text not null,
  subject_hash text not null,
  replicate_model_version text,
  status text not null default 'queued' check (status in ('queued', 'training', 'ready', 'failed')),
  training_seconds numeric,
  created_at timestamptz not null default now()
);

create index if not exists loras_lookup_idx on public.loras (video_id, subject_hash);

-- ---------- Messages (chat transcript) ----------
create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  role text not null check (role in ('user', 'assistant', 'system', 'tool')),
  content text,
  tool_calls_json jsonb,
  created_video_id uuid references public.videos (id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists messages_project_idx on public.messages (project_id, created_at asc);

-- ---------- Jobs ----------
-- status expands PRD §7 with every stage any tool actually emits so the
-- dispatcher can write a single top-level status without losing fidelity.
-- Fine-grained stage_logs stay in stage_logs_json as LongJobMessage[] blobs.
create table if not exists public.jobs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  video_id uuid references public.videos (id) on delete set null,
  tool_name text not null,
  params_json jsonb not null default '{}'::jsonb,
  status text not null default 'queued' check (status in (
    'queued',
    'running',
    'masking',
    'scene_graph',
    'training_lora',
    'keyframe',
    'propagating',
    'verifying',
    'retrying',
    'compositing',
    'generating',
    'downloading',
    'transcribing',
    'burning',
    'succeeded',
    'failed'
  )),
  stage_logs_json jsonb not null default '[]'::jsonb,
  replicate_ids_json jsonb not null default '[]'::jsonb,
  trigger_run_id text,
  output_url text,
  output_video_id uuid references public.videos (id) on delete set null,
  error text,
  verify_score numeric,
  retry_count integer not null default 0,
  parent_job_id uuid references public.jobs (id) on delete set null,
  cogs_usd numeric,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists jobs_project_idx on public.jobs (project_id, created_at desc);
create index if not exists jobs_status_idx on public.jobs (status);

-- ---------- Eval tables (EVAL track) ----------
create table if not exists public.eval_runs (
  id uuid primary key default gen_random_uuid(),
  tool_name text not null,
  edit_class text,
  manifest_ref text,
  clip_ref text not null,
  job_id uuid references public.jobs (id) on delete set null,
  verify_score numeric,
  retried boolean not null default false,
  latency_ms integer,
  cogs_usd numeric,
  notes text,
  created_at timestamptz not null default now()
);

create index if not exists eval_runs_tool_class_idx on public.eval_runs (tool_name, edit_class, created_at desc);

-- ---------- Realtime publication ----------
-- FE subscribes to Postgres changes on `jobs` via `job:{id}` channel convention.
-- Ensure the table is part of the realtime publication.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'jobs'
  ) then
    execute 'alter publication supabase_realtime add table public.jobs';
  end if;
end$$;
