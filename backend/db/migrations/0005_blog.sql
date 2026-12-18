-- 0005: admin blog (posts and uploaded images).
-- Same rules as 0002/0003: all access goes through the Express backend, RLS is
-- enabled with no policies, and every privilege is revoked from the API roles.
--
-- A post is public when status = 'published' and published_at <= now().
-- A scheduled post is a published row with a future published_at, so it goes
-- live at that time with no background job.
-- Image bytes live in the private Storage bucket blog-images; storage_key
-- never leaves the backend.

create table public.blog_media (
  id           uuid primary key default gen_random_uuid(),
  storage_key  text not null,
  content_type text not null,
  byte_size    integer not null,
  uploaded_by  uuid references public.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  constraint blog_media_storage_key_key unique (storage_key),
  constraint blog_media_content_type_check check (content_type in ('image/jpeg', 'image/png', 'image/webp', 'image/gif')),
  constraint blog_media_byte_size_check check (byte_size between 1 and 5242880)
);

create index blog_media_uploaded_by_idx on public.blog_media (uploaded_by);

create table public.blog_posts (
  id              uuid primary key default gen_random_uuid(),
  slug            text not null,
  title           text not null,
  excerpt         text not null default '',
  -- sanitized by the backend before it is stored
  body_html       text not null default '',
  -- plain text derived from body_html (search, reading time)
  body_text       text not null default '',
  cover_media_id  uuid references public.blog_media (id) on delete set null,
  tags            text[] not null default '{}',
  seo_title       text,
  seo_description text,
  author_name     text not null,
  status          text not null default 'draft',
  published_at    timestamptz,
  reading_minutes integer not null default 1,
  created_by      uuid references public.users (id) on delete set null,
  updated_by      uuid references public.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint blog_posts_slug_key unique (slug),
  constraint blog_posts_slug_format check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) between 1 and 120),
  constraint blog_posts_title_check check (btrim(title) <> '' and char_length(title) <= 200),
  constraint blog_posts_excerpt_check check (char_length(excerpt) <= 320),
  constraint blog_posts_tags_check check (cardinality(tags) <= 5),
  constraint blog_posts_seo_title_check check (char_length(seo_title) <= 70),
  constraint blog_posts_seo_description_check check (char_length(seo_description) <= 170),
  constraint blog_posts_author_name_check check (btrim(author_name) <> '' and char_length(author_name) <= 80),
  constraint blog_posts_status_check check (status in ('draft', 'published')),
  constraint blog_posts_reading_minutes_check check (reading_minutes >= 1),
  constraint blog_posts_published_has_date check (status <> 'published' or published_at is not null)
);

create index blog_posts_published_idx on public.blog_posts (published_at desc) where status = 'published';
create index blog_posts_tags_idx on public.blog_posts using gin (tags);
create index blog_posts_status_updated_idx on public.blog_posts (status, updated_at desc);
create index blog_posts_created_by_idx on public.blog_posts (created_by);
create index blog_posts_updated_by_idx on public.blog_posts (updated_by);
create index blog_posts_cover_media_id_idx on public.blog_posts (cover_media_id);
create index blog_posts_title_trgm_idx on public.blog_posts using gin (title extensions.gin_trgm_ops);

create trigger blog_posts_set_updated_at before update on public.blog_posts
  for each row execute function public.set_updated_at();

alter table public.blog_media enable row level security;
alter table public.blog_posts enable row level security;

do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on public.blog_media from %I', r);
      execute format('revoke all on public.blog_posts from %I', r);
    end if;
  end loop;
end
$$;
