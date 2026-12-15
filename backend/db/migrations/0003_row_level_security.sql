-- 0003: lock every table away from the Supabase Data API.
-- All access goes through the Express backend, which connects with
-- DATABASE_URL as the table owner (not subject to RLS). RLS is enabled on
-- every table and no policies are created, so the REST roles get nothing.
-- Grants are revoked as well, so access is denied before RLS is even checked.
-- service_role is included: its key is used for Storage only, never for tables.

alter table public.users              enable row level security;
alter table public.profiles           enable row level security;
alter table public.notes              enable row level security;
alter table public.bundles            enable row level security;
alter table public.bundle_notes       enable row level security;
alter table public.purchases          enable row level security;
alter table public.coupons            enable row level security;
alter table public.coupon_items       enable row level security;
alter table public.coupon_redemptions enable row level security;
alter table public.otps               enable row level security;
alter table public.view_logs          enable row level security;
alter table public.admin_audit_logs   enable row level security;
alter table public.notifications      enable row level security;
alter table public.settings           enable row level security;
alter table public.contact_messages   enable row level security;

-- Safety net: any other table in public (for example schema_migrations)
-- gets RLS too. db/check-rls.js fails CI if a table is ever missed.
do $$
declare
  t record;
begin
  for t in
    select c.relname
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity
  loop
    execute format('alter table public.%I enable row level security', t.relname);
  end loop;
end
$$;

-- Revoke existing and future privileges. The roles only exist on Supabase,
-- so each is skipped when absent (plain Postgres in tests creates stubs).
do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on all tables in schema public from %I', r);
      execute format('revoke all on all sequences in schema public from %I', r);
      execute format('revoke all on all functions in schema public from %I', r);
      execute format('alter default privileges in schema public revoke all on tables from %I', r);
      execute format('alter default privileges in schema public revoke all on sequences from %I', r);
      execute format('alter default privileges in schema public revoke all on functions from %I', r);
    end if;
  end loop;
end
$$;
