-- 0009: old blog slugs that redirect to the post they belonged to.
-- Same rules as 0005: all access goes through the Express backend, RLS is
-- enabled with no policies, and every privilege is revoked from the API roles.
--
-- A row is written when a post that has been published is renamed. It points at
-- the post id, not at a slug, so repeated renames never build a chain.

create table public.blog_slug_redirects (
  old_slug   text primary key,
  post_id    uuid not null references public.blog_posts (id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint blog_slug_redirects_slug_format check (old_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(old_slug) between 1 and 120)
);

create index blog_slug_redirects_post_id_idx on public.blog_slug_redirects (post_id);

alter table public.blog_slug_redirects enable row level security;

do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on public.blog_slug_redirects from %I', r);
    end if;
  end loop;
end
$$;
