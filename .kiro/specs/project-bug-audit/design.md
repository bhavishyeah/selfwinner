# Project Bug Audit Bugfix Design

## Overview

The audit of SelfWinner (React/Vite frontend at the repository root, Node/Express backend in `backend/`) found 44 defects (bugfix.md 1.1 to 1.44). They fall into seven areas: payments, PDF access, auth/OTP, admin, profile/dashboard, dead code and config. Several are exploitable today: a client can choose which item a payment unlocks (1.1), paid PDFs are reachable through public Cloudinary URLs (1.9), and a MongoDB credential is committed in `backend/makeAdmin.js` (1.41).

**Platform decision (from the user):** the data layer moves from MongoDB/Mongoose to Supabase Postgres, and file storage moves from Cloudinary and local uploads to Supabase Storage. The custom Node/Express backend and the custom auth stay: own JWT, email OTP and Google login. Supabase Auth is not used. Deployment is Vercel (frontend) and Railway (backend). Because the migration rewrites the data layer that every fix touches, it is a new first group, Group M, and the existing fix groups A to G are re-expressed for Postgres. Their root causes and expected behavior do not change. There is no data migration: the old MongoDB data was the user's own test data, it is disposable, and the only copy sits in an offline Railway volume that will not be recovered. Supabase starts empty. The Postgres schema is derived from the Mongoose models in `backend/models/` plus the fixes in this design (see M1 for the model-to-table mapping).

The fix strategy is to make the server the source of truth. Payment, entitlement and PDF delivery decisions are made from server-side records, never from request bodies or client-visible paths. Fixes are grouped by area and applied in severity order. Each group is independently shippable and keeps existing endpoint paths and response envelopes (requirement 3.13), so working pages keep working while fixes land.

Security model after the migration: all database and storage access goes through the Express backend. The frontend never talks to Supabase. The service-role key and database URL exist only in Railway environment variables. Row Level Security (RLS) is enabled on every table with no policies, so the public `anon` and `authenticated` API roles can read and write nothing. Storage buckets are private.

**Credential status and user steps before any code change.** The credential in `backend/makeAdmin.js` line 3 (also in git history as `backend/makeAdmin.mjs`) is the user `mongo` on a Railway-hosted MongoDB. That Railway service is offline because the trial expired, so the leaked password can no longer reach a database, and the data on its volume will not be recovered. It is still treated as burned. No Atlas database holds live data: the user's only Atlas project is `selfwin` (cluster `selfwin.8vxbotm.mongodb.net`), and the Atlas users `selfwinner_app` and `selfwinner_migrate` are not needed. The `selfwinner.b9cdfx5` URI that was in Railway used a placeholder password and was never live. The file itself still has to be cleaned because it is tracked (Group 0 stays). Steps for the user, all optional:
1. Delete the Railway MongoDB service and its volume, if the Railway account is recoverable.
2. Delete the unused Atlas users (`selfwinner_app`, `selfwinner_migrate`) or the unused Atlas project. No `MIGRATION_MONGODB_URI` is needed anywhere.
3. Remove `MONGODB_URI` from the root `.env` (see Group G).
4. Optionally scrub history with `git filter-repo` or BFG. This rewrites shared history, so it needs the user's approval.

Backend hosting stays on Railway and the frontend on Vercel. The Railway plan is expired, so the user needs a working paid plan or trial credit before the deployment task.

The same rotation applies to any other secret that was ever committed or shared. The audit did not open the `.env` files, so their contents were not checked. Cloudinary keys are retired once Supabase Storage is in use (and, if the user chooses to import the existing PDFs, once that import is verified).

## Glossary

- **Bug_Condition (C)**: The condition under which a defect appears. Each fix group has its own C, listed in Bug Details.
- **Property (P)**: The correct behavior for inputs where C holds. These are the numbered Correctness Properties.
- **Preservation**: Behavior for inputs where C does not hold, which must be identical before and after the fix (bugfix.md 3.1 to 3.14).
- **Entitlement**: The rule that decides whether a user may read a note's PDF. A user is entitled if the note is free, or they have a completed non-refunded purchase of the note, or of a bundle that contains it.
- **Purchase (pending)**: A server-side row created at `create-order` that fixes `user_id`, `item_type`, the item reference and expected `amount` for a Razorpay order. `verify` reads from it.
- **Viewer token**: A short-lived JWT with a single purpose (`aud: "pdf-view"`) bound to one user and one note, used to stream a PDF. It is distinct from the login JWT.
- **verifyPayment**: `verifyPayment` in `backend/controllers/paymentController.js`. It confirms a Razorpay payment and records the purchase.
- **viewNote**: `viewNote` in `backend/controllers/viewerController.js`. It delivers the PDF.
- **pdfPath**: The `notes` column that holds the storage object key (formerly the Cloudinary public id). It must never reach clients.
- **OTP flow**: `sendOTP`, `verifyOTP`, `resendOTP` in `backend/controllers/otpController.js`.
- **Supabase Postgres**: The hosted Postgres database. The backend connects with `DATABASE_URL` through the `pg` driver. This is plain Postgres access, not Supabase Auth.
- **Service-role key**: `SUPABASE_SERVICE_ROLE_KEY`. It bypasses RLS and is used only by the backend for Storage calls.
- **RLS**: Row Level Security. Enabled on every table with no policies, so API roles other than the backend see nothing.
- **Data-access layer (repositories)**: Modules in `backend/repositories/` that replace the Mongoose models. Controllers call them and never build SQL themselves.
- **Signed URL**: A Supabase Storage URL that works for a short time (60 seconds here) for one object in a private bucket.
- **Group**: A set of related fixes (M, then 0 and A to G) applied together, ordered by severity. Group M is the platform migration.

## Bug Details

### Bug Condition

Each area has its own condition. A single input is "buggy" if it satisfies the condition of at least one area. Bugfix.md numbers are in brackets. The platform migration adds three configuration conditions (public bucket, table without RLS, service key outside the server) so the new platform cannot reintroduce the PDF leak or the credential exposure.

**Formal Specification:**
```
FUNCTION isBugCondition(input)
  INPUT: input of type Request (HTTP request, UI interaction, or repository state)
  OUTPUT: boolean

  RETURN isPaymentBug(input)
      OR isPdfAccessBug(input)
      OR isAuthOtpBug(input)
      OR isAdminBug(input)
      OR isProfileDashboardBug(input)
      OR isDeadCodeBug(input)
      OR isConfigBug(input)
END FUNCTION

FUNCTION isPaymentBug(input)                                  // 1.1 - 1.8
  RETURN (input.route = "POST /api/payments/verify"
          AND signatureValid(input)
          AND (input.body.itemId != order(input.body.orderId).itemId
               OR input.body.itemType != order(input.body.orderId).itemType
               OR input.body.amount != order(input.body.orderId).amount
               OR order(input.body.orderId).userId != input.user.id))
      OR (input.route IN ["verify", "create-order"]
          AND (duplicatePurchaseWouldBeCreated(input) OR userAlreadyOwnsItem(input)))
      OR (input.route = "create-order" AND input.body.couponCode exists
          AND (NOT isString(input.body.couponCode) OR couponRulesNotEnforced(input)))
      OR (input.action = "apply coupon" AND razorpayOrderCreated(input))
      OR (input.event = "purchase completed" AND (platformFee, creatorShare) not stored)
      OR (input.action = "admin refund" AND razorpayRefundNotCalled(input))
END FUNCTION

FUNCTION isPdfAccessBug(input)                                // 1.9 - 1.13, 1.30 - 1.33
  RETURN (input.route IN ["GET /api/notes", "GET /api/notes/:id"] AND response contains "pdfPath")
      OR (input.request targets publicStorageUrl(note) AND no entitlement check ran)
      OR (input.route = "GET /api/viewer/:id" AND token IN input.query)
      OR (input.item.status = "inactive" AND input.route IN ["GET note", "GET bundle", "create-order", "viewNote"])
      OR (input.user owns bundle AND input.note IN bundle AND hasAccess(noteController) = false)
      OR (input.route = "GET /api/notes" AND input.query.value NOT isString OR containsUnescapedPattern)
      OR (input.action = "delete note" AND storageObjectRemains(input))
END FUNCTION

FUNCTION isAuthOtpBug(input)                                  // 1.14 - 1.22
  RETURN (input.user registered via OTP AND loginWithOriginalPassword(input.user) fails)
      OR (input.route STARTS WITH "/api/otp")
      OR (input.route = "POST /api/auth/register")
      OR (input.route IN otpRoutes AND (attemptsUnbounded OR codeLoggedOrReturned OR noCooldown))
      OR (input.route = "POST /api/auth/google" AND input.user.isActive = false)
      OR (env.JWT_SECRET unset AND signerSecret != verifierSecret)
      OR (input.route = "POST /api/auth/login" AND status = 401 AND clientRedirectsAndDropsMessage(input))
END FUNCTION

FUNCTION isAdminBug(input)                                    // 1.23 - 1.29
  RETURN (input.route IN ["GET /api/admin/notes", "GET /api/admin/transactions"]
          AND joinsColumn("uploader"))
      OR (input.route = "PUT /api/admin/notes/:id" AND input.body.status IN ["approved", "rejected", "pending"])
      OR (input.action = "export audit CSV" AND NOT hasAuthorizationHeader(input))
      OR (input.action IN ["user update", "delete", "ban", "note write", "bundle write"]
          AND NOT auditLogged(input))
      OR (input.action = "update user" AND input.body.role NOT IN allowedRoles)
END FUNCTION

FUNCTION isProfileDashboardBug(input)                         // 1.34 - 1.39
  RETURN (input.page = "/profile-setup" AND propsMissing(["user", "setUser"]))
      OR (input.action = "save profile" AND callSignature != updateUserProfile(profile))
      OR (input.page = "/dashboard" AND (profileNotFetched OR purchaseFilterUsesMockShape))
      OR (input.click = "bundle card" AND input.target = "/bundle/:id")
      OR (input.url NOT IN knownRoutes AND page = Home)
END FUNCTION

FUNCTION isDeadCodeBug(input)                                 // 1.40
  RETURN input.file IN deadFileList OR input.export IN unusedExportList
END FUNCTION

FUNCTION isConfigBug(input)                                   // 1.41 - 1.44, plus platform security
  RETURN (input.file IN trackedFiles AND containsCredential(input.file))
      OR (input.startup AND requiredEnvVarMissing(input.env))
      OR (input.origin NOT IN explicitAllowList AND corsAllows(input.origin))
      OR (input.error AND response exposes error.message)
      OR (input.table IN appTables AND NOT rlsEnabled(input.table))
      OR (input.bucket IN appBuckets AND bucket.public = true)
      OR (input.secret IN [serviceRoleKey, databaseUrl] AND input.location IN [frontendBundle, trackedFiles, VercelEnv])
END FUNCTION
```

### Examples

- Payment: A user creates a 49-rupee order for note A, pays, then calls `verify` with `itemId` = note B (priced 999). Current: note B is unlocked and `amount` can be any number. Expected: 400, nothing recorded.
- Payment: Two parallel `verify` calls for the same order. Current: two purchase rows and `purchases` incremented twice. Expected: one row, one increment.
- PDF: An anonymous visitor calls `GET /api/notes/:id`. Current: the response includes `pdfPath`, and `https://res.cloudinary.com/<cloud>/raw/upload/<pdfPath>` downloads the paid PDF. Expected: no file location in the response, the bucket is private, and the file is only reachable through the server after the entitlement check.
- PDF: The viewer URL contains `?token=<login JWT>`. Expected: the viewer fetches the file with an `Authorization` header or a short-lived viewer token.
- Auth: A user signs up through OTP and then logs in with the same password. Current: 401, because the password is hashed twice. Expected: 200 with a JWT. The OTP endpoints themselves return 404 today because `otpRoutes.js` is not mounted.
- Auth: A banned user signs in with Google. Current: `isActive` is reset to true and a token is issued. Expected: 403 and `is_active` unchanged.
- Admin: Opening the admin panel. Current: `GET /api/admin/notes` returns 500 (`populate('uploader')`), and the dashboard is empty. Expected: each section loads on its own.
- Admin: Approving a note. Current: `status: 'approved'` fails schema validation with 500. Expected: the state is saved.
- Dashboard: `/profile-setup` throws on `user.id` because props are missing. Saving a profile posts the string user id as the body and gets 400.
- Navigation: Clicking a bundle card on Home goes to `/bundle/:id` and lands on Home. Expected: `/bundles/:id`. An unknown URL should show a 404 page.
- Config: Cloning the repo exposes a working database credential. Expected: no credential in tracked files, and a rotated password.
- Platform: A table created without `ENABLE ROW LEVEL SECURITY` is readable through the Supabase REST API with the public anon key. Expected: every table has RLS on and no policies, so the same request returns nothing.
- Platform: A bucket created as public serves any PDF at a permanent URL. Expected: the bucket is private and the URL returns an error.
- Edge case: A note with `price: 0` still counts as free and needs no purchase (preserved, 3.2). Creating a bundle with `price: 0` is now accepted (2.33).

## Expected Behavior

### Preservation Requirements

**Unchanged Behaviors:**
- A valid Razorpay payment for the correct item, user and amount records one purchase, increments `purchases` and unlocks the item (3.1).
- Free items (price 0) stay accessible without a purchase (3.2).
- Valid 10/20/30/40/50% coupons produce the same rounded paise amount (3.3). Invalid or empty coupons keep returning 400 or 404 (3.4).
- Entitled users (direct or through a bundle) keep PDF access, and others keep getting 403 (3.5).
- Active Google users keep signing in and receive a JWT with their role (3.6). Password login keeps returning a JWT, and wrong credentials keep returning "Invalid credentials" (3.7).
- Non-admins keep receiving 401/403 on admin and note/bundle write routes (3.8). Admin upload, settings, transactions and notification creation keep working (3.9).
- Public listing filters, sorting and `hasAccess` flags keep working (3.10). Public pages stay public, and `NoteView`, `BundleView`, `Dashboard`, `ProfileSetup` stay login-only (3.11).
- `/api/profile` CRUD keeps one profile per user (3.12).
- Existing endpoint paths, HTTP methods and the `success` plus resource-key envelope stay the same (3.13). The repositories keep returning both `id` and `_id` (the same uuid) on every resource so the frontend, which reads `_id`, keeps working.
- `.env` files stay git-ignored, and `uploads/` stays git-ignored and not served statically (3.14).

**Scope:**
All inputs where `isBugCondition` is false must behave exactly as before. This includes:
- Payments for the correct item with a valid signature, and free-item access.
- Login with correct or incorrect credentials for single-hash accounts.
- Browsing public pages, notes and bundles with valid string filters.
- Admin routes with valid input that previously succeeded.

## Hypothesized Root Cause

Findings come from reading the code. Nothing was run against a database or gateway, so each cause below should be confirmed by the exploratory tests before the fix is written. The causes are independent of the database engine, so they are the same on Postgres.

1. **Trusting the client (payments, PDF)**: `verifyPayment` reads `itemType`, `itemId` and `amount` from the body and never loads the Razorpay order or a pending record. `getAllNotes` and `getNote` return full records, and `viewNote` builds a public Cloudinary URL.
   - Uploads are stored as public assets, so a leaked `pdfPath` is enough.
   - Auth for the PDF stream uses the login JWT in the query string.

2. **Missing integrity constraints**: No unique constraint on `orderId` or `paymentId`, and the duplicate check is a read-then-write. The purchase schema lacks refund, coupon, fee and share fields, so those values are silently dropped.

3. **Mismatched names and values between layers**: `sname` vs `name`, `uploader` vs `uploadedBy`, `approved/rejected/pending` vs `active/inactive`, `NOTE` vs `note`, `id` vs `_id`, `/bundle/:id` vs `/bundles/:id`, `updateUserProfile(userId, profile)` vs `(profile)`. These come from code written against a mock backend (`types.ts`, `mockBackend.ts`) and later moved to the real API.

4. **Feature written but never wired**: `otpRoutes.js` is not mounted, `AuthForm` only offers Google, `validateCoupon` is never called, three admin sections have no render block, `isNewUser` is never returned. Duplicated hashing is a separate flaw in the same flow (OTP hashes, the model hook hashes again).

5. **Duplicated or divergent configuration**: The JWT secret fallback exists in two signers but not in the verifiers. Two Razorpay clients, two Cloudinary-adjacent paths, two `SecurePDFViewer` files, and a root `package.json` that carries backend dependencies. The credential in `makeAdmin.js` is a hardcoded one-off script value.

6. **No input and abuse hardening**: No `helmet`, rate limiting or body limit. Filter values go straight into queries and regular expressions. Controllers return `error.message`.

7. **Migration risk (new, not a cause of the 44 defects)**: Moving to Postgres can reintroduce the same defects in new forms if it is done naively: a table without RLS, a public bucket, a `SELECT *` that returns `pdf_path`, string-built SQL instead of parameters, or a read-then-write payment path without a transaction. Group M and the re-expressed groups close these on purpose.

## Correctness Properties

Property 1: Bug Condition - Payments are bound to the server-side order

_For any_ `verify` or `create-order` request where `isPaymentBug` holds (a body that disagrees with the stored order, a replayed or concurrent verify, a re-purchase of an owned item, a non-string or out-of-rule coupon, a coupon preview, a completed purchase, or a refund), the fixed code SHALL take item, user and amount from the server record, reject mismatches without recording anything, create exactly one purchase per `orderId` and `paymentId` (enforced by unique constraints and one database transaction that also increments `purchases` and redeems the coupon), compare signatures in constant time without logging secrets, enforce coupon rules and store the coupon, preview coupons without creating a Razorpay order, store `platformFee` (5%) and `creatorShare` (95%), and call the Razorpay refund API before marking a purchase refunded.

**Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8**

Property 2: Bug Condition - PDFs and catalog data are reachable only through entitlement

_For any_ request where `isPdfAccessBug` holds, the fixed code SHALL omit `pdfPath` and any file location from every client response, store PDFs as private Supabase Storage objects, deliver the file only after one shared entitlement check (free, direct purchase, or purchased bundle, excluding refunded) through a backend proxy or a 60-second signed URL using a header or a short-lived single-purpose viewer token, log each view, return 404 or reject for inactive items, delete the storage object when a note is deleted, validate MIME type, signature, price and status on upload, and accept only string, parameterized, escaped, capped query filters.

**Validates: Requirements 2.9, 2.10, 2.11, 2.12, 2.13, 2.30, 2.31, 2.32, 2.33**

Property 3: Bug Condition - Authentication and OTP are correct and abuse-resistant

_For any_ request where `isAuthOtpBug` holds, the fixed code SHALL store the password hash exactly once so that login with the original password succeeds, mount and expose the OTP routes (or remove the flow by decision), generate OTPs with `crypto.randomInt`, store only a hash, bound attempts and resends, never log or return the code, reject banned users on Google login with 403 without changing `is_active`, share one JWT secret helper that fails fast when unset, return the documented `/auth/me` fields, apply `helmet` and rate limits, and let the frontend show the server's 401 message for failed logins.

**Validates: Requirements 2.14, 2.15, 2.16, 2.17, 2.18, 2.19, 2.20, 2.21, 2.22**

Property 4: Bug Condition - The admin panel loads, moderates and audits correctly

_For any_ admin request or UI action where `isAdminBug` holds, the fixed code SHALL join the `uploaded_by` user, load each admin section independently with error handling, persist the moderation states and related fields in the `notes` table, write a redacted audit entry with the true client IP for every data-changing admin action, export audit logs through an authenticated request with newline-separated, quoted, formula-safe rows, validate roles (database enum and application check) and protect the last admin inside a transaction, and render or remove the unfinished sections, notifications and settings.

**Validates: Requirements 2.23, 2.24, 2.25, 2.26, 2.27, 2.28, 2.29**

Property 5: Bug Condition - Profile, dashboard and navigation work with the real API

_For any_ page load or UI action where `isProfileDashboardBug` holds, the fixed frontend SHALL give `ProfileSetup` its user and setter, call `updateUserProfile(profile)` with array `hobbies` and lowercase `gender`, load the profile and purchases from the real endpoints using real field names including bundle contents, navigate to existing routes, render a 404 page for unknown URLs and send the Contact form to a backend endpoint.

**Validates: Requirements 2.34, 2.35, 2.36, 2.37, 2.38, 2.39**

Property 6: Bug Condition - The repository and platform are clean and configured safely

_For any_ repository state, deployment or startup where `isDeadCodeBug` or `isConfigBug` holds, the fixed project SHALL contain no credential in tracked files (the leaked Railway MongoDB credential is dead because that service is offline, and no live Atlas data exists), no unused or duplicate files or exports, `.env.example` files for frontend and backend, startup validation of required variables including the Supabase ones, `EMAIL_PORT`/`EMAIL_SECURE` honored with TLS verification on, correct per-package dependencies and scripts, an explicit CORS allow-list returning 403, generic client errors, and `app` separated from `listen`. Every table SHALL have RLS enabled with no policies, every bucket SHALL be private, and the service-role key and `DATABASE_URL` SHALL exist only in Railway environment variables.

**Validates: Requirements 2.40, 2.41, 2.42, 2.43, 2.44**

Property 7: Preservation - Non-buggy behavior is unchanged

_For any_ input where `isBugCondition` returns false, the fixed code SHALL produce the same result as the original code, preserving valid payment verification, free access, correct coupon amounts, entitled PDF access and 403 for others, Google and password login, admin authorization, admin upload and settings, public listing and filters, public/login-only page access, profile CRUD, endpoint paths and response envelopes, and the git-ignore rules for `.env` and `uploads/`.

**Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 3.10, 3.11, 3.12, 3.13, 3.14**

## Fix Implementation

### Changes Required

Fixes are ordered by severity. Group M comes first because every later group is written against Postgres and Supabase Storage. Group 0 (credential rotation) is manual, starts immediately and does not wait for Group M. A group starts only when its Critical and High items are understood. Backend paths are relative to `backend/`.

#### Group M: Supabase migration (foundation for all groups)

**Files**: new `db/migrations/*.sql`, new `config/db.js` (pg pool, replaces the Mongoose connection), new `config/supabase.js`, new `repositories/*.js` (replace `models/*.js`), new `services/storage.js`, new optional `scripts/import-pdfs-from-cloudinary.js`, `middleware/uploadMiddleware.js`, all controllers (call repositories instead of models), `package.json`.

**M1. Postgres schema (SQL migrations).** Plain versioned `.sql` files applied by the Supabase CLI (`supabase db push`) or a small runner. Every table lives in the `public` schema, uses `uuid` primary keys (`gen_random_uuid()`), `timestamptz` timestamps with `created_at`/`updated_at`. The custom `users` table is separate from Supabase's `auth.users`, which stays unused.

**Schema source.** The Postgres schema is derived from the Mongoose models in `backend/models/` plus the fixes in this design. Nothing is copied from a database. Mapping of each Mongoose model to its Postgres table:

| Mongoose model (`backend/models/`) | Postgres table |
| --- | --- |
| `userModel.js` | `users` |
| `profileModel.js` | `profiles` |
| `noteModel.js` | `notes` |
| `bundleModel.js` | `bundles` plus `bundle_notes` (the embedded note list becomes a join table) |
| `purchaseModel.js` | `purchases` |
| `otpModel.js` | `otps` |
| `adminAuditLogModel.js` | `admin_audit_logs` |
| `notificationModel.js` | `notifications` |
| `settingsModel.js` | `settings` |

New tables with no Mongoose model, introduced by the fixes: `coupons`, `coupon_items`, `coupon_redemptions` (replace `config/couponCodes.js`), `view_logs` (Group B) and `contact_messages` (Group E).

| Table | Key columns and constraints |
| --- | --- |
| `users` | `email text unique not null` with a lowercase check (planned as citext, see "As built" below), `name not null`, `password_hash`, `google_id unique`, `role user_role not null default 'student'` (enum `student`,`admin`), `is_active bool default true`, `token_version int default 0`, `must_reset_password bool default false`, `last_login_at` |
| `profiles` | `user_id uuid unique references users on delete cascade` (one profile per user, 3.12), `college`, `course`, `semester`, `gender` (check lowercase enum), `hobbies text[]`, `phone`, other existing profile fields |
| `notes` | `title`, `description`, `category`, `college`, `course`, `semester`, `price numeric(10,2) check (>= 0)`, `pdf_path text not null` (storage key, never selected by public queries), `status text check in ('draft','pending','approved','rejected','inactive','active')` (published = `active`, see Group D), `featured bool`, `rejected_reason`, `views int`, `purchases int`, `uploaded_by uuid references users on delete set null`, `last_edited_by`, `last_edited_at`; indexes on `status`, `(college, course, semester)`, `category`, and a `tsvector`/`pg_trgm` index on title and description |
| `bundles` | `title`, `description`, `price numeric(10,2) check (>= 0)`, `college`, `course`, `semester`, `status`, `purchases int` |
| `bundle_notes` | `(bundle_id references bundles on delete cascade, note_id references notes on delete restrict)` primary key, which de-duplicates notes in a bundle (1.33) and blocks deleting a note that a bundle still references (1.12) |
| `purchases` | `user_id uuid references users on delete set null`, `former_user_id uuid`, `item_type check in ('note','bundle')`, `note_id references notes on delete set null`, `bundle_id references bundles on delete set null`, `item_title text` (snapshot for history), `amount numeric(10,2) check (>= 0)`, `status check in ('pending','completed','failed','refunded')`, `order_id text not null unique`, `payment_id text unique` (nullable, partial by nature of unique over nulls), `coupon_code`, `discount_amount`, `platform_fee`, `creator_share`, `check (platform_fee + creator_share = amount)` when completed, `refund_status`, `refund_reason`, `refunded_at`, `refund_amount`, `refund_type`, `razorpay_refund_id`; check that `item_type` matches the one non-null item column while the purchase is pending; partial unique index `(user_id, note_id)` and `(user_id, bundle_id)` `where status = 'completed'` so a user cannot own an item twice |
| `coupons` | `code citext unique`, `percent int check (10..50)`, `expires_at`, `max_uses`, `used_count int`, `per_user_limit`, `active bool` |
| `coupon_items` | `(coupon_id, note_id or bundle_id)` rows restricting a coupon to specific items; no rows means all items |
| `coupon_redemptions` | `coupon_id`, `user_id`, `purchase_id unique`, so per-user limits are a count over this table inside the payment transaction |
| `otps` | `email citext`, `purpose`, `code_hash`, `password_hash` (pending signup), `name`, `attempts int`, `last_sent_at`, `expires_at`; partial unique index on `email` for the active row; a cleanup job deletes expired rows (replaces the Mongoose TTL index) |
| `view_logs` | `user_id`, `note_id`, `ip inet`, `viewed_at` (Group B) |
| `admin_audit_logs` | `admin_id`, `admin_email`, `action`, `target_type`, `target_id`, `details jsonb` (redacted), `ip inet`, `created_at`; index on `created_at` and `action` |
| `notifications`, `settings` | `settings(key text primary key, value jsonb)`; notifications with `status` and `scheduled_at` |
| `contact_messages` | Group E contact form |

**As built (task 5.2), differences from the table above:**
- **Location and runner:** migrations are `backend/db/migrations/NNNN_name.sql`, applied by `backend/db/migrate.js` (one transaction per file, advisory lock, `public.schema_migrations` with a SHA-256 checksum; editing an applied file is refused). The Supabase CLI is not used because it needs Docker. Scripts: `npm run db:status|db:migrate|db:check|db:storage -- --env .env.test`.
- **No citext:** `users.email`, `otps.email`, `contact_messages.email` are `text` with a `check (email = lower(btrim(email)))` and a unique constraint; `coupons.code` is `text` with `check (code = upper(btrim(code)))`. Repositories must lowercase emails and uppercase coupon codes before every insert and lookup. Reason: Supabase installs extensions in the `extensions` schema, and citext operators silently fall back to case-sensitive `text` comparison when that schema is not on the `search_path`.
- **Kept from the models:** `notes.subject` (required), `users.profile_picture`, `users.college/course/semester`, `bundles.created_by`, `purchases.signature`. **Dropped:** `notes.pdfUrl` (the public Cloudinary URL behind 1.9).
- **Added:** `bundle_notes.position` (keeps the old `noteIds` order), `purchases.currency`, `purchases.discount_percent`, `otps.send_count`, `contact_messages` fields follow `pages/Contact.tsx` (name, college, email, phone, message, with length limits). `profiles` has no `phone`; the phone field belongs to the contact form.
- **otps:** `unique (email, purpose)` instead of a partial unique index (an expiry predicate cannot be used in an index). Purposes: `signup`, `password_reset`.
- **purchases:** a `pending` row must reference exactly one item, so `on delete set null` on `note_id`/`bundle_id` fails while a pending order exists. `deleteNote` and `deleteBundle` (Group B) must first mark stale pending orders for that item `failed`.
- **Grants:** `service_role` loses table, sequence and function privileges too (its key is used for Storage only), in addition to `anon` and `authenticated`.
- **Bucket:** created by `backend/db/setup-storage.js` through the Storage API (service key), not by SQL, so the migrations stay plain Postgres.

Every migration ends with `alter table ... enable row level security` for every table and creates no policies. A CI check lists tables in `public` with `relrowsecurity = false` and fails if any exist. The backend connects with `DATABASE_URL` as the table owner, which is not subject to RLS, so the backend works while the REST API roles get nothing (no grants to `anon` or `authenticated`: `revoke all on all tables in schema public from anon, authenticated`). Check constraints and enums put the rules that were Mongoose validators (status, role, gender, price) into the database.

**M2. No data migration; first admin.** The old MongoDB data (users, notes, purchases, payments) was the user's own test data and is disposable. It is not migrated and no migration script is written. Supabase starts empty. The first admin is created by signing up (Google or OTP) and then running the fixed `makeAdmin.js` against Postgres (`node makeAdmin.js <email>`, Group 0). Coupons are the one thing seeded: `config/couponCodes.js` is read once by a seed migration to fill `coupons`, because those codes are application configuration, not user data.
**M3. Data-access layer replacing the Mongoose models.** `repositories/` has one module per aggregate (`userRepo`, `profileRepo`, `noteRepo`, `bundleRepo`, `purchaseRepo`, `couponRepo`, `otpRepo`, `auditRepo`, `settingsRepo`, `contactRepo`). Rules:
- Driver: `pg` with a shared `Pool` from `config/db.js`. Supabase-js is used only for Storage. Reason: the payment, coupon and last-admin flows need real multi-statement transactions with row locks, which the Supabase REST client cannot do. A `withTransaction(fn)` helper does `BEGIN`, `COMMIT` and `ROLLBACK` on one client.
- All SQL uses parameters (`$1`, `$2`). No string-built SQL. Sort columns come from a whitelist.
- No `select *`. Each repository selects explicit columns, and public mappers never include `pdf_path`, `password_hash`, `token_version` or emails of other users.
- Mappers return `id` and `_id` (same uuid) plus camelCase names matching the existing response shapes, so the API contract stays stable (3.13). Joins replace `populate`: for example `notes` left join `users` on `uploaded_by`, returning only `uploadedBy: { id, name }` publicly.
- Mongoose hooks and virtuals go away. The password is hashed once by a single `hashPassword()` call in the auth service, not by a model hook (this removes the cause of 1.14).
- Connection: `DATABASE_URL` is the Supabase pooler string (session mode, port 5432) because Railway outbound connections may not have IPv6 for the direct host. The exact string is confirmed from the Supabase dashboard (Connect panel) when the project is created. Pool size is small (for example 10), TLS on (`ssl: { rejectUnauthorized: true }` with Supabase's CA if required).
- `config/db.js` throws on connection failure and the caller (`server.js`) decides to exit (Group G).

**M4. Supabase Storage plan (private buckets, entitlement-gated PDFs).**
1. One private bucket, name from `SUPABASE_NOTES_BUCKET` (default `notes-pdfs`), created by a migration or setup script with `public: false`, `fileSizeLimit` 50 MB and `allowedMimeTypes: ['application/pdf']`. No storage policies are created. No bucket is ever public, and the frontend never gets a Supabase key.
2. Object key: `notes/<note_id>/<random-uuid>.pdf`. The key goes into `notes.pdf_path`. It is not guessable and never returned to clients.
3. Upload: `middleware/uploadMiddleware.js` uses `multer` memory storage (50 MB limit, one file), validates MIME type and the `%PDF-` signature, then `services/storage.js` uploads with the service-role client (`upload(key, buffer, { contentType: 'application/pdf', upsert: false })`). If the database insert fails afterwards, the object is removed; if the object upload fails, no row is written.
4. Delivery after the entitlement check (`viewNote`). **Decision: backend proxy** (the signed-URL alternative below is not built unless the decision changes):
   - Chosen: backend proxy. The backend downloads the object with the service-role client and streams it to the response with `Content-Type: application/pdf`, `Content-Disposition: inline` and `Cache-Control: private, no-store`. The Supabase URL never reaches the browser.
   - Alternative: `createSignedUrl(key, 60)` returned in a JSON response or a redirect. It is acceptable because the URL is valid for about a minute and issued only after the check, but the object location is then briefly visible. The proxy is the default because it also keeps the viewer-token and view-log flow identical to Group B.
5. Delete and replace: `deleteObject(key)` after the database transaction commits. A failure is logged and a periodic orphan sweep lists storage keys without a matching `notes.pdf_path` and reports them.
6. Existing PDFs (optional, user-approved). The note metadata (title, price, ownership) is lost with the old database, so the existing Cloudinary PDFs are not needed for the site to work. If the user wants them, `scripts/import-pdfs-from-cloudinary.js` downloads each PDF from Cloudinary (using the existing Cloudinary keys, which are retired afterwards), uploads it under the new key and prints a list of the new storage keys. The user then re-enters title, price and other fields through the admin panel, which creates the `notes` rows. Otherwise the user uploads fresh PDFs through the admin panel. The script verifies size and SHA-256, is resumable, and runs only after the user chooses the import in task 2 and approves a dry-run listing. Local files in `backend/uploads/` are not imported, and the two local PDFs in `backend/uploads/notes/` (one is a personal resume) may be deleted (decided).
7. Because the old Cloudinary assets are public, they stay reachable until deleted. After the import (or if the user skips it), the user may delete the Cloudinary originals (a separate, user-approved step).

**M5. Cutover.** There is no data to copy and no hold period.
1. Build and test on a branch against a new Supabase project in Mumbai (`ap-south-1`). The Free plan is fine for this. Before production the user upgrades the project to Pro, because Free projects pause after about a week of inactivity. Apply the migrations to the empty project.
2. Cutover: point the Railway backend at Supabase by switching its environment variables (`DATABASE_URL`, `SUPABASE_*`), deploy, create the first admin with `makeAdmin.js`, and smoke test (login, buy a test note, view the PDF). No maintenance window is needed because there is nothing to copy.
3. Rollback: `git revert` of the deployment commits and a redeploy. No rollback to MongoDB is needed beyond that, because no live MongoDB data exists.
4. After Postgres is in place: remove `mongoose`, `mongodb`, `mongodb-memory-server` (once the Mongo-build tests are retired), `cloudinary`, `multer-storage-cloudinary` and `MONGODB_URI` from the repository (Group F).

#### Group 0: Credential rotation (Critical, manual, 1.41 / 2.41)

1. **User action (optional)**: the leaked credential is unreachable because the Railway MongoDB service is offline. Optionally delete the Railway MongoDB service and volume, and the unused Atlas users or project. No `MIGRATION_MONGODB_URI` is created. Nothing in code can do this.
2. **`makeAdmin.js`**: reads `DATABASE_URL` from `dotenv`, takes the target email from `process.argv[2]`, and runs a parameterized `update users set role = 'admin' where email = $1 returning id`, then exits. It exits with a usage message if either value is missing. The hardcoded connection string and personal email are removed. Until Group M is deployed, the existing Mongo version reads `MONGODB_URI` the same way. The first admin on Supabase is created with this script after the first signup.
3. **History**: note in the final report that the leaked `mongo` credential belonged to an offline Railway MongoDB and is treated as burned. History scrubbing is optional and happens only with the user's approval, because it rewrites shared history.

#### Group A: Payments, coupons, revenue (Critical to Medium, 1.1 to 1.8)

**Files**: `controllers/paymentController.js`, `repositories/purchaseRepo.js`, `repositories/couponRepo.js`, `db/migrations` (purchases, coupons, coupon_items, coupon_redemptions), `config/couponCodes.js` (replaced by the `coupons` table), `routes/paymentRoutes.js`, `controllers/adminController.js`, `services/paymentService.ts`, `pages/BundleView.tsx`, `pages/NoteView.tsx`.

1. **Server-side pending purchase (1.1)**: `createOrder` inserts a `purchases` row with `status = 'pending'`, `user_id`, `item_type`, the item reference (`note_id` or `bundle_id`), expected `amount` and `order_id`. `verifyPayment` loads it by `order_id` and `user_id`, then ignores `itemType`, `itemId` and `amount` from the body. It also checks the payment amount through `razorpay.payments.fetch`. A row that belongs to another user is a 404, not a different error.
2. **Atomicity (1.2)**: Uniqueness is a constraint: `unique (order_id)`, `unique (payment_id)`, and the partial unique index on completed `(user_id, note_id)` and `(user_id, bundle_id)`. `verifyPayment` runs in one transaction: `select ... from purchases where order_id = $1 and user_id = $2 for update`; if the status is not `pending` return the existing result without changes (replay is harmless); otherwise `update purchases set status = 'completed', payment_id = $3 ... where order_id = $1 and status = 'pending'`; then `update notes set purchases = purchases + 1 where id = $4` (or bundles), and the coupon redemption (item 4), then `COMMIT`. A unique violation (`23505`) on `payment_id` or the ownership index is mapped to 409 and rolls everything back. `createOrder` checks ownership first and returns 409, and the partial unique index is the backstop for races.
3. **Hygiene (1.3)**: Remove body, signature and expected-HMAC logging. Use `crypto.timingSafeEqual` on equal-length buffers. Use one Razorpay client from `config/razorpay.js` and delete the duplicate in the controller. Key presence is checked in startup validation (Group G), not by throwing during import.
4. **Coupons (1.4, 1.5)**: Coupons are rows in `coupons` (with `coupon_items` for item restrictions and `coupon_redemptions` for use tracking), seeded from the old code list so existing codes keep working. `validateCoupon` and `createOrder` share one `applyCoupon` helper. It returns 400 for non-string input. Redemption happens inside the verify transaction: `select ... from coupons where id = $1 for update`, check `expires_at`, `active`, `used_count < max_uses` and the per-user count from `coupon_redemptions`, insert the redemption row (unique on `purchase_id`), then `update coupons set used_count = used_count + 1`. If a rule fails at verify time the payment is still valid and recorded (the user already paid the discounted amount), and the event is logged for admin review; the strict check happens at `createOrder`. The purchase stores `coupon_code` and `discount_amount`. The code list is removed from `BundleView.tsx`, and `handleApplyCoupon` calls `validateCoupon`. `NoteView` gets the same input. Percentages 10 to 50 and rounding stay identical for existing codes (3.3), and the `amount` unit (rupees versus paise) stays what the code uses today, confirmed from the existing payment code.
5. **Fee split (1.6)**: In the verify transaction, store `platform_fee = round(amount * 0.05, 2)` and `creator_share = amount - platform_fee`, so the check constraint `platform_fee + creator_share = amount` always holds. `getStats` reports gross and net with `sum()` queries over completed purchases.
6. **Creator role (1.7)**: Not built in this pass. Per 2.7 the requirement is recorded as not implemented and no UI mentions it. The `user_role` enum can be extended later with `alter type ... add value 'creator'`. A separate spec is needed for application, approval, uploads and payouts.
7. **Refunds (1.8)**: The refund columns exist in the schema. `refundTransaction` validates the amount (positive, not above the paid amount), claims the purchase atomically (`update purchases set refund_status = 'processing' where id = $1 and status = 'completed' and refund_status is null returning ...`), then calls `razorpay.payments.refund` outside any open transaction (a network call must not hold row locks), then updates `status`, `refunded_at`, `refund_amount`, `refund_type` and `razorpay_refund_id`. If the Razorpay call fails, `refund_status` is cleared and the error is returned. Only full refunds revoke access. `getUserPurchases` filters to `status = 'completed'`.

#### Group B: PDF access and catalog (Critical to Low, 1.9 to 1.13, 1.30 to 1.33)

**Files**: `controllers/noteController.js`, `controllers/viewerController.js`, `controllers/bundleController.js`, `middleware/uploadMiddleware.js`, `repositories/noteRepo.js`, `repositories/bundleRepo.js`, `services/storage.js`, `routes/viewerRoutes.js`, new `utils/entitlement.js`, `pages/SecurePDFViewer.tsx`, `pages/NoteView.tsx`, `services/notesService.ts`, `index.html`.

1. **Hide file locations (1.9)**: Public and user-facing queries use explicit column lists that exclude `pdf_path`, and the public mapper returns only `uploadedBy.name`, not the email. Only `viewerController` and the delete path read `pdf_path`, through a separate `noteRepo.getStorageKey(id)`.
2. **Private storage and delivery (1.9, 1.10)**: PDFs are objects in the private Supabase bucket (Group M4). `viewNote` checks entitlement, then streams the object through the backend or returns a 60-second signed URL. Existing Cloudinary PDFs are imported only if the user chooses to (M4 item 6); otherwise the user uploads fresh PDFs.
3. **Viewer auth (1.10)**: A `POST /api/viewer/:id/token` call (login JWT in the header) returns a viewer token (`aud: 'pdf-view'`, 60 s). The viewer uses the token or fetches with an `Authorization` header. `viewNote` checks that the user exists and is active, the note is `active`, and inserts a `view_logs` row (user, note, time, IP). A 401 is returned and handled in the viewer as an expired session.
4. **Viewer client (1.11)**: Delete `downloadFakePDF` and the alert. Block save and print silently. Load pdf.js once (keep the `index.html` tag, remove the dynamic script). Add `catch` and a bounded retry to `loadPDF`, with an error state.
5. **Cleanup on delete (1.12)**: `deleteNote` runs in a transaction: the `bundle_notes` foreign key (`on delete restrict`) makes the delete fail while a bundle references the note, and the controller returns 409 listing the bundles (or removes the note from bundles first when the admin confirms). `purchases.note_id` is `on delete set null` and `purchases.item_title` keeps history readable. After commit, `storage.deleteObject(key)` removes the PDF. The unused `pdfUrl` field is not carried into the new schema.
6. **Upload validation (1.13)**: Check the MIME type and `%PDF-` signature, validate `price` (finite, >= 0) and `status` (enum), and return 400, with the database check constraints as a second line. Draft/publish uses the status values from Group D. Bulk import and note export are not built here. The UI stubs and `bulkImportNotes` are removed (2.13 allows removal).
7. **One entitlement function (1.30, 1.31)**: `utils/entitlement.js` exports `hasAccess(user, note)`, implemented as one SQL query: the note is free (`price = 0`), or `exists` a completed purchase for the note, or `exists` a completed purchase of a bundle joined through `bundle_notes` to the note. `noteController`, `bundleController`, `paymentController.checkAccess` and `viewerController` all call it, and the list endpoints use a set-based version of the same query so `hasAccess` is computed for a page of notes in one round trip. Inactive items return 404 for non-admins, and `createOrder` and `viewNote` reject them.
8. **Queries (1.32, 1.33)**: A `cleanFilters` helper accepts only string values and caps `limit` (for example 50). Values reach SQL only as parameters. Text search uses `ILIKE` with `%`, `_` and `\` escaped (or full-text search), sort columns come from a whitelist, so operator injection and pattern abuse cannot happen. Add `category` and `title` filters. Views use `update notes set views = views + 1 where id = $1`, counted once per user or session. `createBundle` accepts `price: 0` and the `bundle_notes` primary key de-duplicates notes, and `updateBundle` accepts metadata fields.

#### Group C: Auth, OTP, Google (Critical to Medium, 1.14 to 1.22)

**Files**: `controllers/otpController.js`, `repositories/otpRepo.js`, `repositories/userRepo.js`, `controllers/authController.js`, `controllers/googleAuthController.js`, `middleware/authMiddleware.js`, `server.js`, new `utils/jwt.js`, new `utils/password.js`, `components/AuthForm.tsx`, `services/api.ts`, `services/authService.ts`.

The custom auth stays. Users live in the app's own `users` table. Supabase Auth, `auth.users` and Supabase JWTs are not used. The backend signs and verifies its own JWT with `JWT_SECRET`.

1. **Double hash (1.14)**: `otps.password_hash` stores the one hash made by `utils/password.js`, and `verifyOTP` inserts the user with that hash as `password_hash`. There is no pre-save hook in the repository layer, so nothing hashes it again. No accounts exist after the move (Supabase starts empty), so no account needs a reset.
2. **Mount OTP (1.15)**: `app.use('/api/otp', otpRoutes)` in `server.js`, with the OTP rate limit. `AuthForm.tsx` gets signup, OTP entry and resend. If the product decision is Google-only, the OTP code is deleted instead (2.15 allows either). This needs a user decision, see the open questions.
3. **Register (1.16)**: Remove `POST /api/auth/register`, or keep it behind OTP verification only. If kept, write `name`, lowercase the email (the column has a lowercase check constraint, see "As built" in M1), enforce a password policy and return generic errors. A duplicate email is caught as unique violation `23505`, not by a read-then-write. Update `authService.register`.
4. **OTP hardening (1.17)**: `crypto.randomInt(100000, 1000000)`, store a hash in `code_hash`, an `attempts` counter incremented atomically (`update otps set attempts = attempts + 1 where email = $1 and expires_at > now() returning attempts`) with a limit of 5, a resend cooldown from `last_sent_at`, no new expiry on resend, no logging or `debug` return, and a neutral message for existing accounts. Expired rows are removed by a cleanup query run on each send and by a scheduled job (the single replacement for the Mongo TTL index).
5. **Platform hardening (1.18)**: Add `helmet`, `express-rate-limit` for login, OTP, coupon, create-order and Google callback, and `express.json({ limit: '100kb' })`. On Railway the rate limiter keys on the real client IP, so `trust proxy` is set (Group D item 3).
6. **Google (1.19)**: Reject inactive users with 403 and stop setting `is_active`. Require `email_verified`. Link only to accounts with a matching verified email under a documented rule, storing `google_id`. Return `isNewUser`.
7. **JWT secret (1.20)**: `utils/jwt.js` exports `getJwtSecret()`, which throws if unset in every environment. Signers and verifiers use it.
8. **`/auth/me` and model (1.21)**: Return `id`, `email`, `name`, `role`, `isActive` and a profile summary (a left join on `profiles`). The `password_hash` column is only read by `userRepo.findForLogin()`, so no other query can return it (this replaces `select: false`). `token_version` is in the JWT and compared on each request for invalidation. The `google-auth-` plain-password special case is replaced by a null `password_hash` with `google_id` set.
9. **Interceptor (1.22)**: In `api.ts`, clear the session and redirect only when the request had a token and the response is 401 on a non-auth route. `/auth/login` errors pass through to the form.

#### Group D: Admin panel and API (High to Low, 1.23 to 1.29)

**Files**: `controllers/adminController.js`, `repositories/noteRepo.js`, `repositories/auditRepo.js`, `repositories/settingsRepo.js`, `pages/Admin.tsx`, `services/adminService.ts`, `controllers/noteController.js`, `controllers/bundleController.js`, `server.js`.

1. **Join (1.23)**: `getAdminNotes` and `getAdminTransactions` use `left join users u on u.id = n.uploaded_by` (the `uploadedBy` relation, which replaces the wrong `uploader` populate) and return the uploader name and, for admins only, the email. Transactions join users and the item (`note_id` or `bundle_id`) and fall back to `item_title` when the item was deleted. In `Admin.tsx`, replace the single `Promise.all` with per-section loaders (`Promise.allSettled` or separate effects) that set an error state per section.
2. **Moderation states (1.24)**: The `notes.status` check constraint allows `draft`, `pending`, `approved`, `rejected`, `inactive` and keeps `active`; `featured`, `rejected_reason`, `last_edited_by` and `last_edited_at` are real columns. Public queries filter to the published state. Existing rows with `active` could map to `approved` through a data update, or `active` stays as the published value so no data change is needed. The second option is lower risk, and the design uses it: published = `active`, new values are added alongside.
3. **Audit log (1.25)**: A `logAdminAction(req, action, target, details)` helper inserts into `admin_audit_logs` (`details jsonb`) with a redaction list, called from `updateUser`, `deleteUser`, `toggleBan`, note and bundle writes. Where the data change is in a transaction, the audit insert is in the same transaction so a change and its log commit together. `updateAdminNote` logs only changed field names. Railway puts the app behind one proxy, so `app.set('trust proxy', 1)` is set once the proxy depth is confirmed on the first deployment, and `ip` stores the true client address.
4. **CSV export (1.26)**: The UI uses an authenticated `fetch`, saves the blob. The server joins rows with `\n`, quotes every field, and prefixes a single quote to values starting with `=`, `+`, `-` or `@`.
5. **User management (1.27)**: Add ban, role change, delete and detail actions to the users section. The `role` column is the `user_role` enum, so invalid values fail in the database as well as in the controller (400). Demoting or deleting an admin runs in a transaction that first locks the admin rows (`select id from users where role = 'admin' and is_active for update`), counts them, and rejects the change if it would leave none, so two concurrent demotions cannot remove the last admin. `deleteUser` sets `purchases.former_user_id` to the user id in the same transaction, and the `on delete set null` foreign key keeps the purchase rows for history.
6. **Unfinished sections (1.28)**: Remove Moderation, Gamification and Admin Access from the nav and `SectionKey`. Implementing them is out of scope.
7. **Notifications and settings (1.29)**: Whitelist settings keys (the `settings` table stores `key` and `value jsonb`). Add a public read endpoint for the announcement banner only if the site shows it. Otherwise remove the notification and settings sections. This is also a product decision (open question below).

#### Group E: Profile, dashboard, navigation (High to Low, 1.34 to 1.39)

**Files**: `App.tsx`, `pages/ProfileSetup.tsx`, `pages/Dashboard.tsx`, `services/authService.ts`, `services/paymentService.ts`, `types.ts`, `pages/Home.tsx`, `pages/Bundles.tsx`, new `pages/NotFound.tsx`, `pages/Contact.tsx`, new backend contact route and `repositories/contactRepo.js`.

1. **Props (1.34)**: Pass `user` and `setUser` in `App.tsx`.
2. **Save profile (1.35)**: Call `updateUserProfile(profile)`, send `hobbies` as an array (split on commas, stored as `text[]`) and lowercase `gender` (matches the column check), and make an empty gender `undefined` instead of `''`. The backend upserts the profile with `insert ... on conflict (user_id) do update`, which keeps one profile per user (3.12).
3. **Dashboard (1.36)**: Fetch `GET /api/profile` and `GET /api/payments/purchases`. The purchases endpoint returns each purchase with its joined note or bundle (and the bundle's notes through `bundle_notes`), so the dashboard no longer needs a populated `itemId`. Use `itemType === 'note' | 'bundle'` and the `_id`/`id` fields, expand bundle purchases to their notes, link "Open" to `/notes/:id`. Replace mock-shaped types with API types.
4. **Routes (1.37, 1.38)**: Link to `/bundles/:id`, remove or implement the `/admin/bundles` link, and add `<Route path="*" element={<NotFound />} />`.
5. **Contact (1.39)**: A `POST /api/contact` endpoint with validation and the rate limit, inserting into `contact_messages` and optionally emailing it. The form shows success or failure from the response.

#### Group F: Dead code (Medium, 1.40 / 2.40)

Delete only files verified to be unreferenced at fix time (search for imports first):
- `components/SecurePDFViewer.tsx`, `pages/Home.backup.tsx`, `index.backup.css`, `services/mockBackend.ts`
- `components/Navbar.tsx`, `SearchBar.tsx`, `FilterBar.tsx`, `NotesTable.tsx`
- `backend/services/emailService.js` (or make it the single mail helper and have `otpController` use it, whichever is smaller), `backend/config/razorpay.js` is kept because Group A uses it
- root `query` file, unused `loginUser`, `getNoteById`, `startPayment`, `confirmPayment`, `checkPaymentStatus`
- `backend/uploads/notes/*.pdf`: contains a personal resume, so the user confirms before deletion
- Once Postgres is in place (Group M): `backend/models/*.js` (replaced by `repositories/`), the Mongoose connection code, the `mongoose` and `mongodb` dependencies, the Cloudinary configuration and `multer-storage-cloudinary`

The `college/course/semester` fields on `User` are not carried into the `users` table, after confirming no code reads them. Deletions use `git rm` so they can be reverted.

#### Group G: Configuration and dependencies (High to Medium, 1.42 to 1.44)

**Files**: `backend/.env` (user-owned), new `.env.example` and `backend/.env.example`, new `config/env.js`, `server.js`, `config/db.js`, `config/supabase.js`, `middleware/errorMiddleware.js`, `controllers/otpController.js`, `package.json`, `backend/package.json`, `vite.config.ts`, `README.md`, `index.html`, `services/api.ts`.

1. **Env (1.42)**: `config/env.js` validates the variables below at startup and exits with one clear message listing what is missing. Beyond presence it checks that `SUPABASE_URL` is an https URL, that `DATABASE_URL` starts with `postgres`, and that no `VITE_` variable holds a server secret. `.env.example` files list names only. The mail transport uses `EMAIL_PORT` and `EMAIL_SECURE` and drops `rejectUnauthorized: false`. The assistant does not edit real `.env` files. The user moves server secrets out of the root `.env` and into `backend/.env` (local) and Railway (deployed).

   Variable split by platform:

   | Variable | Where | Purpose |
   | --- | --- | --- |
   | `VITE_API_URL` | Vercel (frontend, build-time, public) | Backend base URL, for example the Railway public URL plus `/api` |
   | `VITE_GOOGLE_CLIENT_ID` | Vercel (public) | Google sign-in button |
   | `SUPABASE_URL` | Railway only | Project URL for the Storage client |
   | `SUPABASE_SERVICE_ROLE_KEY` | Railway only, secret | Storage access, bypasses RLS. Never in Vercel, git or the frontend |
   | `DATABASE_URL` | Railway only, secret | Supabase Postgres pooler connection string for `pg` |
   | `SUPABASE_NOTES_BUCKET` | Railway only | Private bucket name, default `notes-pdfs` |
   | `JWT_SECRET` | Railway only, secret | Signs the app's own JWTs and viewer tokens |
   | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | Railway only (key id is also returned by the API to the checkout) | Payments |
   | `GOOGLE_CLIENT_ID` | Railway only | Verifies Google ID tokens (same value as the public `VITE_GOOGLE_CLIENT_ID`) |
   | `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_SECURE`, `EMAIL_USER`, `EMAIL_PASSWORD` | Railway only | OTP and contact mail |
   | `FRONTEND_URL` | Railway only | CORS allow-list entry for the Vercel domain (comma-separated for more) |
   | `NODE_ENV`, `PORT` | Railway (`PORT` is provided by Railway) | Runtime |
   | Cloudinary keys | Local machine only, only if the optional PDF import is used | Used by the import script, never set on Railway or Vercel, deleted afterwards |

   The frontend has no Supabase variables at all, not even the anon key, because it never calls Supabase. `MONGODB_URI` and `CLOUDINARY_*` are removed from the backend's required list once Group M is deployed. There is no `MIGRATION_MONGODB_URI`.
2. **Dependencies (1.43)**: Remove backend packages from the root `package.json`, and `mysql2` and `axios` from `backend/package.json`. Add `pg`, `@supabase/supabase-js`, and remove `mongoose`, `mongodb`, `cloudinary` and `multer-storage-cloudinary` once Postgres is in place. Move `nodemon` to the backend and set `dev` to `nodemon server.js`. Remove `GEMINI_API_KEY` from `vite.config.ts`, rewrite the README for this project, and remove the `aistudiocdn` importmap. `api.ts` throws a clear error if `VITE_API_URL` is unset in production and uses `http://localhost:5000/api` in development. After changes, run `npm install` and a build in both packages. Railway runs `npm start` in `backend/` (root directory set to `backend`), and Vercel builds the root with `vite build`.
3. **CORS and errors (1.44)**: An explicit origin list from `FRONTEND_URL`. A rejected origin returns 403. Controllers log the error and return generic messages. `errorMiddleware` returns generic text for 500s, and maps Postgres error codes (`23505` unique violation to 409, `23503` foreign key to 409, `23514` check violation to 400) without exposing the SQL message. Split `app.js` (create the app) from `server.js` (connect and listen), and let `connectDB` throw so the caller decides whether to exit. Mount `/api/auth/google` before `/api/auth` and list every route in the index.
4. **Platform checks (new)**: Startup logs (without values) that the service-role key and `DATABASE_URL` are set, and a check script verifies that every `public` table has RLS enabled and that the notes bucket exists and is not public.

### Order of work

1. Group 0 (user rotates the credential immediately, then `makeAdmin.js` is fixed). This does not wait for the others.
2. Group M (schema, repositories, storage, cutover to an empty Supabase project). Group G's `config/env.js` and `.env.example` land with it because the new variables are needed from the first deploy.
3. Group A, B, C (Critical and High security defects), written on the repositories. C item 1 and item 7 early because they unblock login.
4. Group D, E (High: admin load, profile crash).
5. Group F last, so deletions do not hide references still needed above, and the Mongoose, `mongodb` and Cloudinary removals wait until Postgres is in place.

Groups A to E can also be fixed on the old stack first if the migration is delayed, but the design assumes the Postgres version because writing each fix twice is wasted work.

### Open questions for the user

- OTP signup or Google-only (affects 1.14 to 1.17 scope).
- Should the Creator role (1.6, 1.7) get its own spec?
- Keep or remove notifications and settings (1.29), and Moderation, Gamification, Admin Access (1.28)?
- Supabase connection string to use from Railway (session pooler is the default assumption). Still open.
- Whether to import the existing Cloudinary PDFs into Supabase (re-entering title and price in the admin panel) or upload fresh ones, and whether to delete the Cloudinary originals afterwards. Still open (asked in task 2).

**Resolved decisions (from the user):**

- ~~Supabase region~~ **Resolved:** Mumbai (`ap-south-1`).
- ~~Supabase plan~~ **Resolved:** Free for now. The user upgrades to Pro after final testing and before real launch. Free projects pause after about a week of inactivity, so the production cutover (task 5.7) must happen on Pro, not on Free. Development and testing may run on Free.
- ~~PDF delivery mode~~ **Resolved:** backend proxy. The Express server streams the PDF after the entitlement check, and the Supabase URL is never exposed to the client. The signed-URL mode is not used and need not be built.
- ~~Scope of the optional PDF import~~ **Resolved:** only PDFs stored on Cloudinary can be imported, and only if the user chooses to. Local files in `backend/uploads/` are not imported.
- ~~Delete the two local PDFs in `backend/uploads/notes/`~~ **Resolved:** yes, both may be deleted, including the personal resume.
- ~~Existing data~~ **Resolved:** all MongoDB data was the user's own disposable test data. It is not migrated. Supabase starts empty and the first admin is created with `makeAdmin.js` against Postgres. There is no Atlas fallback and no hold period.

## Testing Strategy

### Validation Approach

The project has no test suite today. Add `vitest` and `supertest` in `backend/` and `vitest` with Testing Library for the frontend. Property tests use `fast-check`. The database for backend tests is real Postgres, not a mock, because the fixes depend on constraints, transactions and row locks. Two options, in order of preference:
**Decided (no Docker on the developer machine):**
1. **Automated tests use embedded Postgres** (the `embedded-postgres` npm package, which runs real Postgres binaries from Node, like `mongodb-memory-server` does for MongoDB). Each test file creates a `test_<random>` schema or database, applies the migrations and drops it at the end. Supabase-only objects (the `anon` and `authenticated` roles, the `storage` schema) are created as stubs in the test setup so the migrations apply unchanged.
2. **Supabase-specific checks run against a separate dev Supabase project** ("selfwinner-dev", Mumbai, Free). Migrations are applied there first, then the RLS check, the `anon`/`authenticated` access tests and the private-bucket tests run against it. Its keys live in `backend/.env.test` (git-ignored), never in `backend/.env`. The production project only receives migrations after they pass on dev, with the user's approval. A Free dev project pauses after about a week without activity and must be resumed in the dashboard before these tests run.

Razorpay is mocked. Storage goes through the `services/storage.js` interface, with an in-memory fake for unit tests and the dev Supabase project's Storage for a few integration tests. `mongodb-memory-server` is needed only for the exploratory and preservation tests on the unfixed MongoDB build, because no live database is reachable. Those tests run against a local or in-memory MongoDB seeded with fixtures.

First write tests that fail on the unfixed code to confirm each root cause, then confirm they pass after the fix and that preservation tests pass both before and after. HTTP-level tests (supertest against the exported `app`) are written against the API contract, so the same test file runs on the unfixed MongoDB build (against an in-memory MongoDB with seeded fixtures, to record failures and golden responses) and on the Postgres build.

### Exploratory Bug Condition Checking

**Goal**: Surface counterexamples on unfixed code to confirm or refute the hypotheses above. Where a hypothesis is wrong, re-hypothesize before fixing.

**Test Plan**: Write one test per area that exercises the buggy input and asserts the correct behavior. Run on the unfixed code and record the failures.

**Test Cases**:
1. **Payment mismatch**: Create an order for note A, call `verify` with note B and a valid signature, and assert 400 and no purchase (will fail on unfixed code).
2. **Concurrent verify**: Send two `verify` calls for one order in parallel and assert one purchase and one increment (will fail on unfixed code).
3. **PDF leak**: `GET /api/notes/:id` anonymously and assert the body has no `pdfPath` (will fail on unfixed code).
4. **OTP login**: Run send, verify, login with the original password and assert 200 (will fail on unfixed code).
5. **OTP route**: `POST /api/otp/send` and assert not 404 (will fail on unfixed code).
6. **Banned Google**: Sign in a banned user and assert 403 and `isActive` false (will fail on unfixed code).
7. **Admin notes**: `GET /api/admin/notes` as admin and assert 200 (will fail on unfixed code).
8. **Moderation**: `PUT` a note with `status: 'approved'` and assert 200 (will fail on unfixed code).
9. **ProfileSetup render**: Render `/profile-setup` via `App` and assert no throw (will fail on unfixed code).
10. **Bundle link**: Click a bundle card on Home and assert the URL is `/bundles/:id` (will fail on unfixed code).
11. **Secret fallback**: Unset `JWT_SECRET`, log in, call `/auth/me`, assert startup fails fast (current behavior is a 401 on every call).
12. **Edge: non-string filter**: `GET /api/notes?college[$ne]=x` and assert it is rejected or ignored (may fail on unfixed code).
13. **Platform (new code only)**: Query every `public` table with the `anon` role and assert no rows and no write access; request a bucket object URL without credentials and assert it fails; grep the built frontend bundle for the service-role key and database URL (these cannot fail on the old code, so they are written with Group M as regression guards).

**Expected Counterexamples**:
- Purchase recorded for the wrong item, duplicate rows, `pdfPath` in responses, 404 on OTP routes, 500 on admin notes and note status updates, a render error on profile setup.
- Possible causes: client-supplied values trusted, missing unique constraints, unmounted route, mismatched field names, missing props.

### Fix Checking

**Goal**: Verify that for all inputs where the bug condition holds, the fixed code produces the expected behavior.

**Pseudocode:**
```
FOR ALL input WHERE isBugCondition(input) DO
  result := fixedSystem(input)
  ASSERT expectedBehavior(result)
END FOR
```

### Preservation Checking

**Goal**: Verify that for all inputs where the bug condition does not hold, the fixed code produces the same result as the original.

**Pseudocode:**
```
FOR ALL input WHERE NOT isBugCondition(input) DO
  ASSERT originalSystem(input) = fixedSystem(input)
END FOR
```

**Testing Approach**: Property-based testing is recommended for preservation checking because it generates many inputs across the domain, catches edge cases that hand-written tests miss, and gives strong evidence that non-buggy behavior is unchanged.

**Test Plan**: Before changing code, record the observed behavior of the unfixed system (MongoDB build) for the non-buggy inputs below as golden responses (run against an in-memory MongoDB seeded with fixtures), then assert the same results on the Postgres build. Fields that legitimately change (ids become uuids, timestamps) are normalized before comparison.

**Test Cases**:
1. **Valid payment**: A valid order and signature for the correct item records one purchase, increments `purchases` and unlocks access (3.1).
2. **Free items and coupons**: For random prices and each of the 10 to 50% codes, the charged amount equals the original rounded value. Price 0 grants access without a purchase (3.2, 3.3, 3.4).
3. **PDF access matrix**: For generated combinations of free/paid, direct/bundle purchase and none, entitled users get the file and others get 403 (3.5).
4. **Login**: Correct password returns a JWT, wrong password returns "Invalid credentials", active Google users get a JWT with role (3.6, 3.7).
5. **Authorization**: Every `/api/admin/*` and note/bundle write route returns 401/403 for anonymous and student callers (3.8).
6. **Listings**: Random valid string filters and sorts return the same active items and `hasAccess` flags as before (3.10).
7. **Route guards and profile CRUD**: Public pages render without login, protected pages redirect, and profile create/read/update/delete keeps one profile per user (3.11, 3.12).
8. **Contract**: Response shapes of the currently working endpoints keep the `success` plus resource-key envelope, and resources keep `_id` next to `id` (3.13). `git check-ignore` still matches `.env` and `uploads/` (3.14).

### Unit Tests

- `verifyPayment`: matching and mismatching order, wrong user, wrong amount, bad signature, replay, unique violation mapped to 409, rollback leaves no partial state.
- `applyCoupon`: expiry, usage limit, per-user limit, non-string input, rounding, redemption inside the transaction.
- `entitlement.hasAccess`: each branch, refunded purchases excluded, set-based version agrees with the single-note version.
- `cleanFilters`, `ILIKE` escaping, whitelist sort, `limit` cap, parameterized queries (a filter value containing a quote or `; drop table` changes nothing).
- OTP: hash storage, atomic attempt limit, cooldown, no code in logs or responses.
- `userRepo` and `password.js`: hash applied exactly once, `findForLogin` is the only reader of `password_hash`.
- Role validation and last-admin protection (two concurrent demotions leave one admin), CSV escaping.
- `storage.js`: key format, signed-URL expiry of 60 seconds, delete after commit.
- Public mappers never output `pdf_path`, `password_hash` or other users' emails.
- `updateUserProfile` payload shape, API interceptor behavior on 401.
- Env validation reports all missing variables, including the Supabase ones.
- Postgres error mapping in `errorMiddleware`.

### Property-Based Tests

- For any (order, body) pair, the recorded purchase equals the order's stored item, user and amount, regardless of what the body claims.
- For any number of concurrent identical `verify` calls (run against real Postgres), exactly one purchase exists and `purchases` increased by one.
- For any user and note, `hasAccess` equals the entitlement rule, and all four controllers agree.
- For any filter object with arbitrary string, array or object values, the generated SQL text is constant and all user input is in the parameter list, and no unescaped `%` or `_` reaches `ILIKE`.
- For any cell in a CSV export, no unquoted cell starts with `=`, `+`, `-` or `@`.
- For any non-buggy request recorded on the unfixed system, the fixed system returns the same status and envelope.

### Integration Tests

- Purchase flow end to end: create order, pay (mocked), verify, open the PDF through the viewer token, and confirm no storage location is ever returned.
- OTP signup: send, verify, log in, call `/auth/me`, and open the dashboard with profile and purchases.
- Admin flow: load the panel with one failing endpoint and confirm other sections render, approve a note and see it in the public list, refund a purchase (mocked Razorpay) and see access revoked, export audit logs with a bearer token.
- Storage: upload a PDF, confirm the object exists in the private bucket and an unauthenticated request to its public-style URL fails, view it as an entitled user and as an unentitled user (403), delete the note and confirm the object is gone.
- RLS and roles: connect as `anon` and `authenticated` and confirm no table can be read or written, and the CI check finds no table without RLS.
- Navigation: unknown URL shows 404, bundle card goes to `/bundles/:id`, `/profile-setup` saves a profile and redirects.
- Startup: missing env variable produces a single clear error. CORS from an unlisted origin returns 403.
- Deployment smoke test (staging): the Vercel build calls the Railway backend, CORS accepts only the Vercel origin, and the Railway logs show the real client IP in audit entries.
- Build: `npm run build` at the root and `node` startup in `backend/` succeed after dependency cleanup, and the frontend bundle contains no Supabase key or database URL.
