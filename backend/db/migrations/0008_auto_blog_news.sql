-- 0008: news drafts for the auto-blog (AI, Tech, Info, Business, Trends).
-- Additive only. Same rules as 0007: RLS enabled with no policies, privileges revoked from the API roles,
-- every foreign key indexed.
--
-- news_kinds is empty by default, so every news kind is OFF until the owner enables it in the admin tab.
-- news_daily_max is the most news drafts per day; it counts inside the existing daily_limit.
alter table public.auto_blog_settings
  add column news_kinds text[] not null default '{}',
  add column news_daily_max smallint not null default 1;
alter table public.auto_blog_settings
  add constraint auto_blog_settings_news_kinds_check
    check (news_kinds <@ array['ai', 'tech', 'info', 'business', 'trends']::text[]),
  add constraint auto_blog_settings_news_daily_max_check check (news_daily_max between 1 and 10);
-- Source links shown in the run log: [{ title, url, outlet }], at most 5.
alter table public.auto_blog_runs
  add column sources jsonb not null default '[]'::jsonb;
alter table public.auto_blog_runs
  add constraint auto_blog_runs_sources_check
    check (jsonb_typeof(sources) = 'array' and jsonb_array_length(sources) <= 5);
-- One row per news item that was drafted or tried, keyed by the normalised URL, so the same item is never written twice.
create table public.auto_blog_news_seen (
  item_key     text primary key,
  category     text not null,
  title        text not null,
  url          text not null,
  published_at timestamptz,
  status       text not null default 'failed',
  attempts     integer not null default 0,
  post_id      uuid references public.blog_posts (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint auto_blog_news_seen_category_check check (category in ('ai', 'tech', 'info', 'business', 'trends')),
  constraint auto_blog_news_seen_status_check check (status in ('used', 'failed')),
  constraint auto_blog_news_seen_key_check check (char_length(item_key) <= 600),
  constraint auto_blog_news_seen_title_check check (char_length(title) <= 300)
);
create index auto_blog_news_seen_created_idx on public.auto_blog_news_seen (created_at desc);
create index auto_blog_news_seen_post_id_idx on public.auto_blog_news_seen (post_id);
create trigger auto_blog_news_seen_set_updated_at before update on public.auto_blog_news_seen
  for each row execute function public.set_updated_at();
alter table public.auto_blog_news_seen enable row level security;
do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on public.auto_blog_news_seen from %I', r);
    end if;
  end loop;
end
$$;
