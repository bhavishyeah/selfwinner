-- 0001: extensions and shared helpers.
-- Supabase installs extensions into the `extensions` schema. The schema is
-- created here too so the same file applies to plain Postgres in tests.

create schema if not exists extensions;

-- Trigram indexes for title/description search (ILIKE '%term%').
create extension if not exists pg_trgm with schema extensions;

-- Keeps updated_at current on every UPDATE.
-- Empty search_path so the function cannot be hijacked through search_path.
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Trigger functions do not need EXECUTE for the caller at fire time.
revoke execute on function public.set_updated_at() from public;
