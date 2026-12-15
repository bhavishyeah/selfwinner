-- 0002: application tables.
-- Derived from the Mongoose models in backend/models/ plus the fixes in
-- .kiro/specs/project-bug-audit/design.md (Group M1). No data is copied.
--
--   userModel.js           -> users
--   profileModel.js        -> profiles
--   noteModel.js           -> notes
--   bundleModel.js         -> bundles, bundle_notes (noteIds array -> join table)
--   purchaseModel.js       -> purchases
--   otpModel.js            -> otps
--   adminAuditLogModel.js  -> admin_audit_logs
--   notificationModel.js   -> notifications
--   settingsModel.js       -> settings
--   (new)                  -> coupons, coupon_items, coupon_redemptions,
--                             view_logs, contact_messages
--
-- Emails and coupon codes are stored normalized (lowercase / uppercase) and
-- enforced with check constraints instead of citext, so comparisons do not
-- depend on the citext extension being on the search_path.
-- Money is numeric(10,2) in rupees, matching the current purchase records.

create type public.user_role as enum ('student', 'admin');

-- users ---------------------------------------------------------------------
create table public.users (
  id                  uuid primary key default gen_random_uuid(),
  email               text not null,
  name                text not null,
  -- null for Google-only accounts (replaces the 'google-auth-' placeholder)
  password_hash       text,
  google_id           text,
  role                public.user_role not null default 'student',
  is_active           boolean not null default true,
  -- bumped to revoke all JWTs of a user
  token_version       integer not null default 0,
  must_reset_password boolean not null default false,
  profile_picture     text,
  -- kept from userModel for compatibility; profiles holds the edited values
  college             text,
  course              text,
  semester            text,
  last_login_at       timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint users_email_key unique (email),
  constraint users_google_id_key unique (google_id),
  constraint users_email_normalized check (email = lower(btrim(email))),
  constraint users_email_format check (position('@' in email) > 1),
  constraint users_name_not_blank check (btrim(name) <> ''),
  constraint users_has_login_method check (password_hash is not null or google_id is not null),
  constraint users_token_version_check check (token_version >= 0)
);

-- profiles ------------------------------------------------------------------
create table public.profiles (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.users (id) on delete cascade,
  college     text not null,
  course      text not null,
  semester    text not null,
  hobbies     text[] not null default '{}',
  language    text not null default 'English',
  gender      text not null default 'prefer not to say',
  personality text not null default '',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  -- one profile per user (preservation 3.12)
  constraint profiles_user_id_key unique (user_id),
  constraint profiles_gender_check check (gender in ('male', 'female', 'other', 'prefer not to say'))
);

-- notes ---------------------------------------------------------------------
create table public.notes (
  id              uuid primary key default gen_random_uuid(),
  title           text not null,
  description     text not null,
  category        text,
  college         text not null,
  course          text not null,
  semester        text not null,
  subject         text not null,
  price           numeric(10, 2) not null default 0,
  -- private Storage key (notes/<note_id>/<uuid>.pdf); never returned to clients
  pdf_path        text not null,
  -- published = 'active' (Group D); moderation states added alongside it
  status          text not null default 'active',
  featured        boolean not null default false,
  rejected_reason text,
  views           integer not null default 0,
  purchases       integer not null default 0,
  uploaded_by     uuid references public.users (id) on delete set null,
  last_edited_by  uuid references public.users (id) on delete set null,
  last_edited_at  timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint notes_pdf_path_key unique (pdf_path),
  constraint notes_title_not_blank check (btrim(title) <> ''),
  constraint notes_price_check check (price >= 0),
  constraint notes_status_check check (status in ('draft', 'pending', 'approved', 'rejected', 'inactive', 'active')),
  constraint notes_views_check check (views >= 0),
  constraint notes_purchases_check check (purchases >= 0)
);

create index notes_status_idx on public.notes (status);
create index notes_academic_idx on public.notes (college, course, semester, subject);
create index notes_category_idx on public.notes (category);
create index notes_price_idx on public.notes (price);
create index notes_uploaded_by_idx on public.notes (uploaded_by);
create index notes_last_edited_by_idx on public.notes (last_edited_by);
create index notes_title_trgm_idx on public.notes using gin (title extensions.gin_trgm_ops);
create index notes_description_trgm_idx on public.notes using gin (description extensions.gin_trgm_ops);

-- bundles -------------------------------------------------------------------
create table public.bundles (
  id          uuid primary key default gen_random_uuid(),
  title       text not null,
  description text not null,
  price       numeric(10, 2) not null,
  college     text not null,
  course      text not null,
  semester    text not null,
  status      text not null default 'active',
  created_by  uuid references public.users (id) on delete set null,
  purchases   integer not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint bundles_title_not_blank check (btrim(title) <> ''),
  constraint bundles_price_check check (price >= 0),
  constraint bundles_status_check check (status in ('active', 'inactive')),
  constraint bundles_purchases_check check (purchases >= 0)
);

create index bundles_status_idx on public.bundles (status);
create index bundles_academic_idx on public.bundles (college, course, semester);
create index bundles_created_by_idx on public.bundles (created_by);

-- The primary key de-duplicates notes in a bundle (1.33). ON DELETE RESTRICT
-- blocks deleting a note that a bundle still references (1.12).
create table public.bundle_notes (
  bundle_id  uuid not null references public.bundles (id) on delete cascade,
  note_id    uuid not null references public.notes (id) on delete restrict,
  -- keeps the order of the old noteIds array
  position   integer not null default 0,
  created_at timestamptz not null default now(),
  primary key (bundle_id, note_id)
);

create index bundle_notes_note_id_idx on public.bundle_notes (note_id);

-- purchases -----------------------------------------------------------------
-- A row is inserted as 'pending' when the Razorpay order is created, and the
-- server binds the payment to it at verify time (1.1). Payment and refund
-- columns are therefore nullable until the payment completes.
create table public.purchases (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid references public.users (id) on delete set null,
  -- keeps the buyer id after an account is deleted
  former_user_id     uuid,
  item_type          text not null,
  note_id            uuid references public.notes (id) on delete set null,
  bundle_id          uuid references public.bundles (id) on delete set null,
  -- snapshot so history stays readable after the item is deleted
  item_title         text,
  amount             numeric(10, 2) not null,
  currency           text not null default 'INR',
  status             text not null default 'pending',
  order_id           text not null,
  payment_id         text,
  signature          text,
  coupon_code        text,
  discount_percent   integer,
  discount_amount    numeric(10, 2),
  -- 95/5 split (1.6): platform_fee = round(amount * 0.05, 2)
  platform_fee       numeric(10, 2),
  creator_share      numeric(10, 2),
  refund_status      text,
  refund_reason      text,
  refund_amount      numeric(10, 2),
  refund_type        text,
  refunded_at        timestamptz,
  razorpay_refund_id text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint purchases_order_id_key unique (order_id),
  constraint purchases_payment_id_key unique (payment_id),
  constraint purchases_razorpay_refund_id_key unique (razorpay_refund_id),
  constraint purchases_item_type_check check (item_type in ('note', 'bundle')),
  constraint purchases_status_check check (status in ('pending', 'completed', 'failed', 'refunded')),
  constraint purchases_amount_check check (amount >= 0),
  constraint purchases_discount_percent_check check (discount_percent between 0 and 100),
  constraint purchases_discount_amount_check check (discount_amount >= 0),
  constraint purchases_platform_fee_check check (platform_fee >= 0),
  constraint purchases_creator_share_check check (creator_share >= 0),
  constraint purchases_refund_status_check check (refund_status in ('processing', 'processed', 'failed')),
  constraint purchases_refund_type_check check (refund_type in ('full', 'partial')),
  constraint purchases_refund_amount_check check (refund_amount >= 0 and refund_amount <= amount),
  -- at most one item column, and it matches item_type
  constraint purchases_one_item check (num_nonnulls(note_id, bundle_id) <= 1),
  constraint purchases_item_column_matches check (
    (note_id is null or item_type = 'note') and (bundle_id is null or item_type = 'bundle')
  ),
  -- a pending order always points at exactly one item and one user
  constraint purchases_pending_has_item check (status <> 'pending' or num_nonnulls(note_id, bundle_id) = 1),
  constraint purchases_pending_has_user check (status <> 'pending' or user_id is not null),
  constraint purchases_paid_has_payment check (status not in ('completed', 'refunded') or payment_id is not null),
  constraint purchases_fee_split check (
    status <> 'completed'
    or (platform_fee is not null and creator_share is not null and platform_fee + creator_share = amount)
  )
);

-- a user cannot own the same item twice (1.2)
create unique index purchases_user_note_completed_key
  on public.purchases (user_id, note_id)
  where status = 'completed' and note_id is not null;
create unique index purchases_user_bundle_completed_key
  on public.purchases (user_id, bundle_id)
  where status = 'completed' and bundle_id is not null;

create index purchases_user_status_idx on public.purchases (user_id, status);
create index purchases_note_id_idx on public.purchases (note_id);
create index purchases_bundle_id_idx on public.purchases (bundle_id);
create index purchases_created_at_idx on public.purchases (created_at desc);

-- coupons (replace config/couponCodes.js) -----------------------------------
create table public.coupons (
  id             uuid primary key default gen_random_uuid(),
  code           text not null,
  percent        integer not null,
  expires_at     timestamptz,
  max_uses       integer,
  used_count     integer not null default 0,
  per_user_limit integer,
  active         boolean not null default true,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint coupons_code_key unique (code),
  constraint coupons_code_normalized check (code = upper(btrim(code)) and code <> ''),
  constraint coupons_percent_check check (percent between 10 and 50),
  constraint coupons_max_uses_check check (max_uses > 0),
  constraint coupons_used_count_check check (used_count >= 0),
  constraint coupons_used_within_max check (max_uses is null or used_count <= max_uses),
  constraint coupons_per_user_limit_check check (per_user_limit > 0)
);

-- No rows for a coupon means it applies to every item.
create table public.coupon_items (
  id         uuid primary key default gen_random_uuid(),
  coupon_id  uuid not null references public.coupons (id) on delete cascade,
  note_id    uuid references public.notes (id) on delete cascade,
  bundle_id  uuid references public.bundles (id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint coupon_items_one_item check (num_nonnulls(note_id, bundle_id) = 1),
  constraint coupon_items_note_key unique (coupon_id, note_id),
  constraint coupon_items_bundle_key unique (coupon_id, bundle_id)
);

create index coupon_items_note_id_idx on public.coupon_items (note_id);
create index coupon_items_bundle_id_idx on public.coupon_items (bundle_id);

create table public.coupon_redemptions (
  id          uuid primary key default gen_random_uuid(),
  coupon_id   uuid not null references public.coupons (id) on delete restrict,
  user_id     uuid references public.users (id) on delete set null,
  purchase_id uuid not null references public.purchases (id) on delete restrict,
  created_at  timestamptz not null default now(),
  -- one redemption per purchase
  constraint coupon_redemptions_purchase_id_key unique (purchase_id)
);

create index coupon_redemptions_coupon_user_idx on public.coupon_redemptions (coupon_id, user_id);
create index coupon_redemptions_user_id_idx on public.coupon_redemptions (user_id);

-- otps ----------------------------------------------------------------------
-- One active row per email and purpose; a resend updates it in place and keeps
-- expires_at (1.18). Expired rows are deleted by the send handler and a job,
-- replacing the Mongoose TTL index.
create table public.otps (
  id            uuid primary key default gen_random_uuid(),
  email         text not null,
  purpose       text not null default 'signup',
  code_hash     text not null,
  -- pending signup: hashed once here, copied as-is into users (1.14)
  password_hash text,
  name          text,
  attempts      integer not null default 0,
  send_count    integer not null default 1,
  last_sent_at  timestamptz not null default now(),
  expires_at    timestamptz not null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint otps_email_purpose_key unique (email, purpose),
  constraint otps_email_normalized check (email = lower(btrim(email))),
  constraint otps_purpose_check check (purpose in ('signup', 'password_reset')),
  constraint otps_attempts_check check (attempts >= 0),
  constraint otps_send_count_check check (send_count >= 1),
  constraint otps_expiry_check check (expires_at > created_at)
);

create index otps_expires_at_idx on public.otps (expires_at);

-- view_logs (Group B) -------------------------------------------------------
create table public.view_logs (
  id        uuid primary key default gen_random_uuid(),
  user_id   uuid references public.users (id) on delete set null,
  note_id   uuid not null references public.notes (id) on delete cascade,
  ip        inet,
  viewed_at timestamptz not null default now()
);

create index view_logs_note_viewed_idx on public.view_logs (note_id, viewed_at desc);
create index view_logs_user_viewed_idx on public.view_logs (user_id, viewed_at desc);

-- admin_audit_logs ----------------------------------------------------------
create table public.admin_audit_logs (
  id          uuid primary key default gen_random_uuid(),
  -- logs outlive the admin account
  admin_id    uuid references public.users (id) on delete set null,
  admin_email text,
  action      text not null,
  target_type text not null,
  target_id   text not null,
  -- redacted before insert (no passwords, tokens, signatures)
  details     jsonb not null default '{}'::jsonb,
  ip          inet,
  created_at  timestamptz not null default now()
);

create index admin_audit_logs_created_at_idx on public.admin_audit_logs (created_at desc);
create index admin_audit_logs_action_idx on public.admin_audit_logs (action);
create index admin_audit_logs_target_idx on public.admin_audit_logs (target_type, target_id);
create index admin_audit_logs_admin_id_idx on public.admin_audit_logs (admin_id);

-- notifications -------------------------------------------------------------
create table public.notifications (
  id           uuid primary key default gen_random_uuid(),
  subject      text not null,
  message      text not null,
  audience     text not null default 'all',
  channel      text not null default 'in_app',
  scheduled_at timestamptz,
  sent_at      timestamptz,
  status       text not null default 'sent',
  created_by   uuid references public.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint notifications_channel_check check (channel in ('in_app', 'email', 'both')),
  constraint notifications_status_check check (status in ('scheduled', 'sent'))
);

create index notifications_status_scheduled_idx on public.notifications (status, scheduled_at);
create index notifications_created_by_idx on public.notifications (created_by);

-- settings ------------------------------------------------------------------
-- Allowed keys are whitelisted in the application (1.29).
create table public.settings (
  key        text primary key,
  value      jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint settings_key_not_blank check (btrim(key) <> '')
);

-- contact_messages (Group E) ------------------------------------------------
-- Fields follow pages/Contact.tsx: name, college, email, phone, message.
create table public.contact_messages (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid references public.users (id) on delete set null,
  name       text not null,
  college    text,
  email      text not null,
  phone      text,
  message    text not null,
  status     text not null default 'new',
  ip         inet,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint contact_messages_email_normalized check (email = lower(btrim(email))),
  constraint contact_messages_name_length check (char_length(btrim(name)) between 1 and 200),
  constraint contact_messages_college_length check (char_length(college) <= 200),
  constraint contact_messages_phone_length check (char_length(phone) <= 30),
  constraint contact_messages_message_length check (char_length(btrim(message)) between 1 and 5000),
  constraint contact_messages_status_check check (status in ('new', 'read', 'resolved'))
);

create index contact_messages_status_created_idx on public.contact_messages (status, created_at desc);
create index contact_messages_user_id_idx on public.contact_messages (user_id);

-- updated_at triggers -------------------------------------------------------
create trigger users_set_updated_at before update on public.users
  for each row execute function public.set_updated_at();
create trigger profiles_set_updated_at before update on public.profiles
  for each row execute function public.set_updated_at();
create trigger notes_set_updated_at before update on public.notes
  for each row execute function public.set_updated_at();
create trigger bundles_set_updated_at before update on public.bundles
  for each row execute function public.set_updated_at();
create trigger purchases_set_updated_at before update on public.purchases
  for each row execute function public.set_updated_at();
create trigger coupons_set_updated_at before update on public.coupons
  for each row execute function public.set_updated_at();
create trigger otps_set_updated_at before update on public.otps
  for each row execute function public.set_updated_at();
create trigger notifications_set_updated_at before update on public.notifications
  for each row execute function public.set_updated_at();
create trigger settings_set_updated_at before update on public.settings
  for each row execute function public.set_updated_at();
create trigger contact_messages_set_updated_at before update on public.contact_messages
  for each row execute function public.set_updated_at();
