-- 0006: unique readers per note and per-user daily usage (screen time and bytes served).
-- Same rules as 0002/0003/0005: all access goes through the Express backend, RLS is
-- enabled with no policies, and every privilege is revoked from the API roles.
--
-- note_readers: one row per (note, user) who actually loaded the PDF in the secure viewer.
-- notes.readers is the maintained count of those rows, so list queries need no join.
-- note_usage_daily: one row per user, note and day (Asia/Kolkata date), never one row per heartbeat.
alter table public.notes add column readers integer not null default 0;
alter table public.notes add constraint notes_readers_check check (readers >= 0);
create table public.note_readers (
  note_id       uuid not null references public.notes (id) on delete cascade,
  user_id       uuid not null references public.users (id) on delete cascade,
  first_read_at timestamptz not null default now(),
  constraint note_readers_pkey primary key (note_id, user_id)
);
create index note_readers_user_idx on public.note_readers (user_id);
create table public.note_usage_daily (
  user_id        uuid not null references public.users (id) on delete cascade,
  note_id        uuid not null references public.notes (id) on delete cascade,
  day            date not null,
  seconds        integer not null default 0,
  bytes_served   bigint not null default 0,
  pdf_requests   integer not null default 0,
  last_viewed_at timestamptz,
  constraint note_usage_daily_pkey primary key (user_id, note_id, day),
  constraint note_usage_daily_seconds_check check (seconds between 0 and 86400),
  constraint note_usage_daily_bytes_check check (bytes_served >= 0),
  constraint note_usage_daily_requests_check check (pdf_requests >= 0)
);
create index note_usage_daily_note_day_idx on public.note_usage_daily (note_id, day);
create index note_usage_daily_day_idx on public.note_usage_daily (day);
-- Back-fill from the only history there is (view_logs).
insert into public.note_readers (note_id, user_id, first_read_at)
select note_id, user_id, min(viewed_at)
  from public.view_logs
 where user_id is not null
 group by note_id, user_id
on conflict do nothing;
update public.notes n
   set readers = (select count(*)::int from public.note_readers r where r.note_id = n.id);
alter table public.note_readers enable row level security;
alter table public.note_usage_daily enable row level security;
do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on public.note_readers from %I', r);
      execute format('revoke all on public.note_usage_daily from %I', r);
    end if;
  end loop;
end
$$;
