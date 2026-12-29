-- 0007: semi-automatic AI blog drafting (settings, topic queue, run log).
-- Same rules as 0002/0003/0005: all access goes through the Express backend, RLS is
-- enabled with no policies, and every privilege is revoked from the API roles.
--
-- The single settings row is created PAUSED: nothing is generated until the owner resumes it.
-- A run row is the claim on a daily slot: the partial unique index lets only one
-- running/succeeded run hold (run_day, slot_no), so overlapping instances cannot double up.
-- run_day is the calendar date in Asia/Kolkata.
create table public.auto_blog_settings (
  id             smallint primary key default 1,
  paused         boolean not null default true,
  daily_limit    integer not null default 3,
  suggest_topics boolean not null default true,
  updated_by     uuid references public.users (id) on delete set null,
  updated_at     timestamptz not null default now(),
  constraint auto_blog_settings_single_row check (id = 1),
  constraint auto_blog_settings_daily_limit_check check (daily_limit between 1 and 10)
);
create index auto_blog_settings_updated_by_idx on public.auto_blog_settings (updated_by);
create trigger auto_blog_settings_set_updated_at before update on public.auto_blog_settings
  for each row execute function public.set_updated_at();
insert into public.auto_blog_settings (id) values (1);
create table public.auto_blog_topics (
  id         uuid primary key default gen_random_uuid(),
  title      text not null,
  kind       text not null,
  notes      text not null default '',
  source     text not null default 'owner',
  status     text not null default 'queued',
  attempts   integer not null default 0,
  post_id    uuid references public.blog_posts (id) on delete set null,
  created_by uuid references public.users (id) on delete set null,
  created_at timestamptz not null default now(),
  used_at    timestamptz,
  constraint auto_blog_topics_title_check check (btrim(title) <> '' and char_length(title) <= 200),
  constraint auto_blog_topics_kind_check check (kind in ('explainer', 'study_tip', 'subject', 'class10_maths')),
  constraint auto_blog_topics_notes_check check (char_length(notes) <= 500),
  constraint auto_blog_topics_source_check check (source in ('owner', 'ai')),
  constraint auto_blog_topics_status_check check (status in ('queued', 'used', 'failed'))
);
create index auto_blog_topics_status_created_idx on public.auto_blog_topics (status, created_at);
create index auto_blog_topics_post_id_idx on public.auto_blog_topics (post_id);
create index auto_blog_topics_created_by_idx on public.auto_blog_topics (created_by);
create table public.auto_blog_runs (
  id            uuid primary key default gen_random_uuid(),
  run_day       date not null,
  slot_no       smallint not null,
  trigger       text not null,
  status        text not null default 'running',
  topic_id      uuid references public.auto_blog_topics (id) on delete set null,
  topic_title   text,
  kind          text,
  post_id       uuid references public.blog_posts (id) on delete set null,
  model         text,
  error_code    text,
  error_message text,
  started_at    timestamptz not null default now(),
  finished_at   timestamptz,
  constraint auto_blog_runs_trigger_check check (trigger in ('schedule', 'manual')),
  constraint auto_blog_runs_status_check check (status in ('running', 'succeeded', 'failed')),
  constraint auto_blog_runs_error_message_check check (char_length(error_message) <= 500)
);
create unique index auto_blog_runs_slot_key on public.auto_blog_runs (run_day, slot_no)
  where status in ('running', 'succeeded');
create index auto_blog_runs_started_idx on public.auto_blog_runs (started_at desc);
create index auto_blog_runs_topic_id_idx on public.auto_blog_runs (topic_id);
create index auto_blog_runs_post_id_idx on public.auto_blog_runs (post_id);
alter table public.auto_blog_settings enable row level security;
alter table public.auto_blog_topics enable row level security;
alter table public.auto_blog_runs enable row level security;
do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on public.auto_blog_settings from %I', r);
      execute format('revoke all on public.auto_blog_topics from %I', r);
      execute format('revoke all on public.auto_blog_runs from %I', r);
    end if;
  end loop;
end
$$;