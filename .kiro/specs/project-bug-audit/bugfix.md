# Bugfix Requirements Document

## Introduction

This document records the findings of a read-only audit of the SelfWinner project (React/Vite frontend in the repository root, `components/`, `pages/`, `services/`; Node/Express/MongoDB backend in `backend/`). No code was changed. Each finding is tagged with a severity (Critical, High, Medium, Low) and the file locations where it occurs, so it can be fixed in a later pass.

Scope notes:
- Backend paths are relative to `backend/`. Frontend paths are relative to the repository root.
- Line numbers are approximate and refer to the files as they were during the audit.
- The `.env` files were not opened (the audit tooling blocked reading them). Only variable names were inspected, through a key-names-only listing.
- Findings were derived by reading the code. Nothing was executed against a running database or payment gateway.

Summary of the most serious problems:
- Payment verification trusts client-supplied item and amount (1.1).
- Private PDFs are reachable through public Cloudinary URLs, and the `pdfPath` is returned to every visitor (1.2).
- A live MongoDB credential is committed in `backend/makeAdmin.js` (1.3).
- Email/OTP signup is unreachable and, if reached, creates accounts that cannot log in (1.4, 1.5).
- The admin panel fails to load because of a bad `populate` (1.16).

## Bug Analysis

### Current Behavior (Defect)

**A. Payments, coupons and revenue**

1.1 [Critical] WHEN a logged-in user calls `POST /api/payments/verify` with a valid Razorpay signature for any order THEN the system records a purchase for whatever `itemType`, `itemId` and `amount` the client sends, without fetching the Razorpay order or checking that the order was created for that item, user or amount. A user can pay for a cheap note and unlock any other note or bundle, and can store an arbitrary `amount`. Location: `controllers/paymentController.js` `verifyPayment` (about lines 135-215); caller `services/paymentService.ts` `verifyPayment`.

1.2 [Medium] WHEN `POST /api/payments/verify` is called twice concurrently for the same order, or the same `paymentId` is replayed with a different `orderId` THEN the system can create duplicate purchase rows and double-increment `purchases`, because the duplicate check is a non-atomic `findOne({ userId, orderId })` and no unique index exists on `orderId` or `paymentId`. Also `createOrder` does not reject a user who already owns the item. Location: `controllers/paymentController.js` `createOrder`, `verifyPayment`; `models/purchaseModel.js` (indexes at lines 52-53).

1.3 [Medium] WHEN a payment is created or verified THEN the system logs the full request body, the client signature and the server-computed expected HMAC, compares signatures with `!==` (not constant-time), and throws at import time if the Razorpay keys are missing (crashing the whole server). The Razorpay client is created twice (`paymentController.js` and the unused `config/razorpay.js`). Location: `controllers/paymentController.js` lines 1-22, 130-160; `config/razorpay.js`.

1.4 [High] WHEN a coupon is used THEN the system applies it with no usage limit, expiry, per-user restriction or item restriction. The same code list is hardcoded in `config/couponCodes.js` and duplicated in the shipped frontend bundle (`pages/BundleView.tsx` lines 13-24), so every code is publicly readable. The coupon is not stored on the purchase record, and a non-string `couponCode` makes `createOrder` return 500 (`couponCode.trim`). Location: `config/couponCodes.js`; `controllers/paymentController.js` `createOrder`, `validateCoupon`; `pages/BundleView.tsx`.

1.5 [Medium] WHEN a user clicks "Apply" on a coupon in the bundle page THEN the system creates a real Razorpay order just to preview the price (`createOrder('bundle', ...)`) instead of calling the existing `validate-coupon` endpoint. This leaves orphan orders on every click. The `NoteView` page has no coupon field at all, so coupons cannot be used on single notes. Location: `pages/BundleView.tsx` `handleApplyCoupon` (about lines 191-233); `services/paymentService.ts` `validateCoupon` (unused); `pages/NoteView.tsx`.

1.6 [High] WHEN a purchase completes THEN the system does not compute or store any creator share or platform fee. The required 95% creator / 5% platform split, creator earnings and payouts do not exist anywhere. `Purchase` has no creator or fee fields, and `getStats` reports gross revenue only. Location: `models/purchaseModel.js`; `controllers/paymentController.js`; `controllers/adminController.js` `getStats`.

1.7 [High] WHEN the product requires a Creator role (application, approval, upload, earnings) THEN the system has no such role or feature. `User.role` allows only `student` and `admin`, there are no creator models, routes or UI, and only admins can upload notes. Location: `models/userModel.js` line 62; `routes/noteRoutes.js`; `App.tsx`.

1.8 [Medium] WHEN a user's purchase is refunded by an admin THEN the system only sets `status = 'refunded'` in MongoDB. It does not call the Razorpay refund API, and `refundReason`, `refundedAt`, `refundAmount` and `refundType` are not in the `Purchase` schema, so they are silently dropped. A partial refund still revokes all access, and `refundAmount` is not validated. `getUserPurchases` also returns refunded and failed purchases. Location: `controllers/adminController.js` `refundTransaction` (about lines 340-358); `models/purchaseModel.js`; `controllers/paymentController.js` `getUserPurchases`.

**B. Secure PDF access**

1.9 [Critical] WHEN any visitor (including unauthenticated) calls `GET /api/notes` or `GET /api/notes/:id` THEN the system returns the full note document including `pdfPath`. `viewNote` builds the file URL as `https://res.cloudinary.com/<cloud>/raw/upload/<pdfPath>`, and the upload middleware stores files as public Cloudinary assets. Anyone can construct the permanent public URL and download paid PDFs without purchasing. Location: `controllers/noteController.js` `getAllNotes`, `getNote`; `controllers/viewerController.js` line 109; `middleware/uploadMiddleware.js`; `models/noteModel.js`. The `uploadedBy` populate also exposes the uploader's email to the public.

1.10 [High] WHEN a PDF is viewed THEN the system authenticates through a JWT passed in the query string (`?token=`), which ends up in browser history, server and proxy logs and Referer headers. `viewNote` does not check that the user still exists or is active, does not check that the note is `active`, and then redirects to the public Cloudinary URL. View logging is only a `views` counter (no per-user, per-time log). There is no expired-session handling for the PDF stream, and tokens live 7 days with no revocation. Location: `controllers/viewerController.js` `viewNote`; `routes/viewerRoutes.js` line 8; `pages/SecurePDFViewer.tsx`, `pages/NoteView.tsx`, `services/notesService.ts` `getNotePDFUrl`.

1.11 [Medium] WHEN a user presses Ctrl+S or Ctrl+P in the viewer THEN the page generates and downloads a fake "CAUGHT IN 4K" PDF and shows an alert saying "IP Logged & Reported" although nothing is sent to the server. The client-side key blocking is the only download protection. pdf.js is also loaded twice (static tag in `index.html` and a new `<script>` appended on every mount, never removed), and `loadPDF` has no error handling or retry limit. Location: `pages/SecurePDFViewer.tsx` (`downloadFakePDF`, `loadPDFJS`, `loadPDF`); `index.html` lines 19-23.

1.12 [Low] WHEN a note is deleted or replaced THEN the system tries to remove a local file at `uploads/notes/<pdfPath>` and never deletes the Cloudinary asset, so deleted paid PDFs stay publicly reachable. Deleting a note also leaves it inside bundles and leaves purchases pointing to a missing item. The `pdfUrl` model field is never written. Location: `controllers/noteController.js` `deleteNote`, `uploadNote` catch block; `models/noteModel.js`.

1.13 [Medium] WHEN a note is uploaded THEN the system validates only the Cloudinary `allowed_formats` and a 50 MB limit. There is no MIME or magic-byte check, `price` is not validated (a non-numeric or negative value gives a 500), `status` is not validated against the enum on update, and there is no endpoint for bulk import (`notesService.bulkImportNotes` just throws), note export, PDF replacement, or a draft/publish step. Location: `middleware/uploadMiddleware.js`; `controllers/noteController.js` `uploadNote`, `updateNote`; `services/notesService.ts` `bulkImportNotes`.

**C. Authentication, OTP and Google login**

1.14 [Critical] WHEN a user registers through the OTP flow and then tries to log in THEN the login fails. `sendOTP` stores a bcrypt hash, `verifyOTP` passes that hash to `User.create`, and the `userModel` pre-save hook hashes it a second time, so `comparePassword(plainPassword)` is always false. Location: `controllers/otpController.js` `sendOTP`, `verifyOTP`; `models/userModel.js` pre-save hook (lines 73-87).

1.15 [Critical] WHEN a visitor calls `/api/otp/send`, `/api/otp/verify` or `/api/otp/resend` THEN the system returns 404 because `routes/otpRoutes.js` is never required or mounted in `server.js`. `AuthForm.tsx` offers Google sign-in only, so email/password signup with OTP is not reachable from the UI either. Location: `server.js` lines 56-76; `routes/otpRoutes.js`; `components/AuthForm.tsx`.

1.16 [High] WHEN a visitor calls `POST /api/auth/register` THEN the system fails with a 500, because it writes `sname` instead of `name` and `name` is required. If that typo were fixed, the route would let anyone create an account without OTP email verification. `register` also does not lowercase the email, enforce a password policy, or normalize errors (it returns `error.message`). The frontend `authService.register` still calls this route. Location: `controllers/authController.js` `register` (line 50); `services/authService.ts` `register`.

1.17 [High] WHEN OTP codes are generated, sent or checked THEN the system has no per-OTP attempt limit, no resend cooldown, and no rate limiting. Codes come from `Math.random`, are stored in plain text, are written to logs, and are returned to the client in the `debug` field when email sending fails. `resendOTP` resets the 10-minute expiry each time. `sendOTP` reveals whether an account exists ("User already exists"). `otpModel` declares the TTL index twice (field-level `expires` and `schema.index`), which makes Mongoose warn about a duplicate index. Location: `controllers/otpController.js` (all handlers); `models/otpModel.js`.

1.18 [High] WHEN the server receives requests THEN there is no rate limiting or `helmet` security headers on any route (login, OTP, coupon validation, create-order, Google callback). `express.json()` has no explicit body size limit. Location: `server.js`; all route files; `backend/package.json` (no `express-rate-limit`).

1.19 [High] WHEN a banned or deactivated user signs in with Google THEN `googleAuth` sets `isActive = true` and issues a token, which reverses the admin ban. The handler also does not check `payload.email_verified`, and it silently links a Google account to any existing password account with the same email. `isNewUser` is never returned, so the frontend branch that sends new users to `/profile-setup` never runs. Location: `controllers/googleAuthController.js` lines 66-77, 143-155; `components/AuthForm.tsx` line 40.

1.20 [Medium] WHEN `JWT_SECRET` is not set and `NODE_ENV` is not `production` THEN tokens are signed with a hardcoded fallback (`selfwinner_dev_jwt_secret_change_me`) in `authController.js` and `userModel.js`, but `authMiddleware.js` and `viewerController.js` verify with `process.env.JWT_SECRET` directly. Every request then fails with 401. The secret fallback logic is also duplicated in two files. Location: `controllers/authController.js` lines 4-16; `models/userModel.js` lines 4-16; `middleware/authMiddleware.js` lines 12, 61; `controllers/viewerController.js` line 24.

1.21 [Medium] WHEN a user calls `GET /api/auth/me` THEN the response omits `name` and the profile, and `password` is not marked `select: false` on the schema (so `.select('+password')` in `login` is meaningless and any unselected query returns the hash). Logout is a no-op and tokens are not revocable. A password beginning with `google-auth-` is stored unhashed and can never log in. Location: `controllers/authController.js` `getMe`, `login`; `models/userModel.js` lines 33-36, 73-87.

1.22 [Medium] WHEN a login attempt returns 401 (wrong password) THEN the shared axios interceptor treats it as an expired session, clears the token, and navigates to `/#/auth`, which can discard the error message shown to the user. Location: `services/api.ts` lines 27-38.

**D. Admin panel and admin API**

1.23 [High] WHEN the admin panel loads THEN `GET /api/admin/notes` fails with a 500, because `getAdminNotes` calls `populate('uploader', ...)` and the `Note` field is `uploadedBy`. `getAdminTransactions` also populates the nonexistent `uploader` on `itemId`. `Admin.tsx` loads everything in a single `Promise.all` with only `try/finally` (no `catch`), so one failing call leaves the whole admin dashboard empty. Location: `controllers/adminController.js` `getAdminNotes` (about line 271), `getAdminTransactions`; `pages/Admin.tsx` lines 68-95.

1.24 [High] WHEN an admin approves, rejects, features or filters "pending" notes THEN the system fails or silently ignores the change. The UI sends `status` values `approved`, `rejected`, `pending`, but `Note.status` only allows `active` and `inactive`, so `save()` throws a validation error (500). The fields `featured`, `rejectedReason`, `lastEditedBy` and `lastEditedAt` are not in `noteModel.js` and are dropped. Location: `pages/Admin.tsx` lines 253-283, 495; `controllers/adminController.js` `updateAdminNote`; `models/noteModel.js` lines 52-56.

1.25 [Medium] WHEN admin actions are performed THEN the audit log covers only note edit (via admin API), settings, refund and notification actions. User update, delete and ban, note upload/update/delete in `noteController`, and all bundle changes are not logged. `updateAdminNote` stores the entire request body in the log. `ipAddress` uses `req.ip` without `trust proxy`, so behind a proxy it records the proxy address. Location: `controllers/adminController.js` (`updateUser`, `deleteUser`, `toggleBan`); `controllers/noteController.js`; `controllers/bundleController.js`; `server.js` (no `app.set('trust proxy')`).

1.26 [Medium] WHEN an admin exports audit logs THEN the "Export CSV" link is a plain `<a href>` to `/api/admin/audit-logs/export`, which cannot send the `Authorization` header, so the download returns 401. If it did succeed, `exportAdminAuditLogsCsv` joins rows with `''` (no newline) producing a single line, has no quoting, and allows CSV formula injection through `adminEmail`. Location: `pages/Admin.tsx` line 451; `services/adminService.ts` line 55; `controllers/adminController.js` `exportAdminAuditLogsCsv`.

1.27 [Medium] WHEN an admin tries to manage users THEN the UI has no ban, delete, role-change or detail action, so the backend routes `PUT/DELETE /api/admin/users/:id`, `PUT /api/admin/users/:id/ban`, `GET /api/admin/users/:id`, `GET /api/admin/purchases` are unused by the frontend. `updateUser` accepts any role string without checking it against the schema enum and lets an admin demote another admin, including the last admin. `deleteUser` leaves the user's purchases orphaned. Location: `pages/Admin.tsx` users section (lines 211-243); `controllers/adminController.js` `updateUser`, `deleteUser`.

1.28 [Low] WHEN an admin opens the Moderation, Gamification or Admin Access sidebar items THEN nothing is shown. The three sections are declared in the nav and in the `SectionKey` type but have no rendering block. Location: `pages/Admin.tsx` lines 20-33 versus 140-442.

1.29 [Low] WHEN an admin creates a notification or edits settings THEN nothing consumes them. Notifications are never delivered (no email or in-app read endpoint, no scheduler for `scheduled`), and settings (such as the announcement banner) are not read by any public endpoint or page. `updateAdminSettings` accepts arbitrary keys with no validation. Location: `controllers/adminController.js` notification and settings handlers; `models/notificationModel.js`; `models/settingsModel.js`.

**E. Notes, bundles and query handling**

1.30 [Medium] WHEN a user who bought a bundle lists notes or opens a note THEN `noteController` (`getAllNotes`, `getNote`, `checkAccess`) reports `hasAccess: false` for notes inside that bundle, while `paymentController.checkAccess` and `viewerController` grant access. The bundle list also does not mark free bundles as accessible. Behavior depends on which endpoint the page happens to call. Location: `controllers/noteController.js`; `controllers/bundleController.js` `getAllBundles`, `getBundle`; `controllers/paymentController.js` `checkAccess`.

1.31 [Medium] WHEN a note or bundle is `inactive` THEN `GET /api/notes/:id` and `GET /api/bundles/:id` still return it to the public, and `createOrder` and `viewNote` do not check `status`, so inactive items can still be bought and viewed. Location: `controllers/noteController.js` `getNote`; `controllers/bundleController.js` `getBundle`; `controllers/paymentController.js` `createOrder`; `controllers/viewerController.js`.

1.32 [Medium] WHEN query parameters are used for filtering THEN the system passes raw values into MongoDB queries and into `$regex` without escaping. A request such as `?college[$ne]=x` injects an operator, and a crafted `search` can cause a slow regex (ReDoS). The same applies to admin `role`, `status`, `search` and `adminEmail` filters, and `getAdminNotes` has an unbounded `limit`. Required filters `category` and a title filter distinct from the description search are not supported. Location: `controllers/noteController.js` `getAllNotes`; `controllers/bundleController.js` `getAllBundles`; `controllers/adminController.js` `getAllUsers`, `getAdminNotes`, `getAdminAuditLogs`.

1.33 [Low] WHEN anyone opens a note page THEN `getNote` increments `views` with a full document `save()` on every request, including repeat loads, bots and unauthenticated calls. `createBundle` rejects `price: 0` (`!price`) and duplicates in `noteIds`, and `updateBundle` cannot change college, course or semester. Bundle price is not checked against the sum of note prices. Location: `controllers/noteController.js` `getNote`; `controllers/bundleController.js` `createBundle`, `updateBundle`.

**F. Profile, dashboard and navigation (frontend)**

1.34 [High] WHEN a user opens `/profile-setup` THEN the page crashes, because `App.tsx` renders `<ProfileSetup />` without the required `user` and `setUser` props, and the component reads `user.id`. Location: `App.tsx` line 133; `pages/ProfileSetup.tsx` lines 10-31.

1.35 [High] WHEN a user saves a profile in `ProfileSetup` or `Dashboard` THEN the request fails. Both call `updateUserProfile(user.id, profile)`, but the function takes only the profile object, so the string user id is posted as the body and the API returns 400. The payload also uses `hobbies` as a string (schema expects an array) and `gender: 'Male'` (schema enum is lowercase), and `ProfileSetup` sends an empty `gender`. Location: `pages/Dashboard.tsx` line 38; `pages/ProfileSetup.tsx` line 25; `services/authService.ts` `updateUserProfile`; `models/profileModel.js`.

1.36 [High] WHEN a student opens the dashboard THEN the profile always shows "Not set" and the purchased notes list is empty. The dashboard reads `user.profile` but `/auth/me` returns no profile and nothing calls `GET /api/profile`. The purchases filter compares `p.itemType === 'NOTE'` (backend value is `note`), matches `n.id` (backend uses `_id`) against a populated `itemId` object, ignores bundle purchases, and "Open" navigates to `/note/:id`, which is not a route. It also passes an unused argument to `getPurchases(user.id)`. The shared `types.ts` models a mock backend, not the real API. Location: `pages/Dashboard.tsx` lines 12-60, 140-150; `types.ts`; `services/paymentService.ts`.

1.37 [Medium] WHEN a user clicks a bundle card on the home page THEN the app navigates to `/bundle/:id`, which does not exist (the route is `/bundles/:id`), and falls through to the wildcard redirect to Home. `Bundles.tsx` links admins to `/admin/bundles` (no route). Location: `pages/Home.tsx` line 339; `pages/Bundles.tsx` line 93; `App.tsx`.

1.38 [Medium] WHEN a user visits an unknown URL THEN `App.tsx` redirects to Home with `path="*"`, so no 404 page exists, which is a required public page. Location: `App.tsx` line 150.

1.39 [Low] WHEN a visitor submits the Contact form THEN the page only logs the data and shows a thank-you alert. There is no backend endpoint, and the code carries a `TODO`. Location: `pages/Contact.tsx` `handleSubmit`.

**G. Dead code, duplicate files and config**

1.40 [Medium] WHEN the codebase is built or reviewed THEN these files are unused or duplicated and should be removed or reconciled: `components/SecurePDFViewer.tsx` (duplicate of `pages/SecurePDFViewer.tsx`, calls the nonexistent `/viewer/:id` API, imports mock-era types), `pages/Home.backup.tsx`, `index.backup.css`, `services/mockBackend.ts`, `components/Navbar.tsx`, `components/SearchBar.tsx`, `components/FilterBar.tsx`, `components/NotesTable.tsx`, `backend/services/emailService.js` (creates a transporter but exports nothing, while `otpController` builds its own), `backend/config/razorpay.js`, `backend/routes/otpRoutes.js`, the root-level `query` file (contains the text "MongoDB"), the unused `Notification`/`Setting` data paths, and the `college/course/semester` fields on `User` that duplicate `Profile`. `backend/uploads/notes/` holds two local PDFs (one is a personal resume) that no code reads. Duplicated helper exports in `authService.ts`, `notesService.ts` and `paymentService.ts` (for example `loginUser`, `getNoteById`, `startPayment`, `confirmPayment`) have no callers. The service stubs `checkPaymentStatus` and `bulkImportNotes` are unfinished.

1.41 [Critical] WHEN the repository is cloned or its history is read THEN a live MongoDB connection string with username and password is exposed in the tracked file `backend/makeAdmin.js` (also present in history as `backend/makeAdmin.mjs`), together with a hardcoded personal admin email. Location: `backend/makeAdmin.js` line 3.

1.42 [High] WHEN the backend is started from `backend/` THEN the environment is incomplete. `backend/.env` defines only `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`, while the code needs `MONGODB_URI`, `JWT_SECRET`, `FRONTEND_URL`, `EMAIL_*`, `GOOGLE_CLIENT_ID`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY` and `CLOUDINARY_API_SECRET`. The root `.env` mixes server secrets (`MONGODB_URI`, `JWT_SECRET`, `RAZORPAY_KEY_SECRET`, `EMAIL_PASSWORD`, `GOOGLE_CLIENT_SECRET`) with `VITE_*` values, and only `VITE_GOOGLE_CLIENT_ID` exists, not the backend `GOOGLE_CLIENT_ID`. `EMAIL_PORT` and `EMAIL_SECURE` are defined but ignored (port 465 is hardcoded), and TLS verification is disabled (`rejectUnauthorized: false`). No `.env.example` documents the variables. The `.env` files themselves are not tracked by git, which is correct. Location: `backend/.env`, `.env`, `controllers/otpController.js` lines 13-28, `services/emailService.js`, `middleware/uploadMiddleware.js`, `controllers/googleAuthController.js` line 4.

1.43 [Medium] WHEN dependencies are installed or scripts are run THEN several mismatches appear. The root `package.json` lists backend packages (`express` 5, `cors`, `multer`, `mysql2`, `nodemailer`, `razorpay`, `bcryptjs`, `jsonwebtoken`, `dotenv`, `google-auth-library`) that the browser app does not use, while the backend uses `express` 4 and `mongoose`. `mysql2` and `axios` in `backend/package.json` are never imported. The backend `dev` script runs `node` (no auto-reload) although `nodemon` is installed only at the root. `vite.config.ts` still defines `GEMINI_API_KEY` from the AI Studio template and the `README.md` describes that template. `index.html` has an `importmap` pointing to `aistudiocdn.com` for React packages that Vite already bundles, and loads pdf.js and Font Awesome from CDNs. `VITE_API_URL` is concatenated without a fallback, so an unset value produces `undefined/api`. Location: `package.json`, `backend/package.json`, `vite.config.ts`, `README.md`, `index.html` lines 74-80, `services/api.ts` line 4.

1.44 [Medium] WHEN the server handles cross-origin requests and errors THEN CORS allows credentials for every `*.selfwinner.com` subdomain, and a blocked origin throws a generic `Error` that the error handler returns as a 500 instead of a 403. Almost every controller returns `error.message` to the client, and `errorMiddleware` returns it for 500s, which leaks internals. `server.js` starts listening at import time and then does `module.exports = app`, and a failed DB connect calls `process.exit(1)` from inside `connectDB`. `server.js` also mounts `/api/auth/google` after `/api/auth` and does not list it in the root endpoint index. Location: `server.js` lines 12-120; `middleware/errorMiddleware.js`; `config/db.js`.

### Expected Behavior (Correct)

2.1 WHEN a logged-in user calls `POST /api/payments/verify` THEN the system SHALL load the Razorpay order (or a server-side pending purchase created at `create-order`), confirm that the order belongs to this user, matches the claimed `itemType`/`itemId`, and has the expected paid amount, and SHALL take `itemType`, `itemId` and `amount` from that server record rather than the request body.

2.2 WHEN a payment is verified concurrently or replayed THEN the system SHALL create exactly one purchase per `orderId`/`paymentId` (unique indexes plus an atomic upsert or transaction), SHALL increment `purchases` once, and SHALL reject `createOrder` for an item the user already owns.

2.3 WHEN payments are created or verified THEN the system SHALL compare signatures with `crypto.timingSafeEqual`, SHALL NOT log signatures, expected HMACs or full request bodies, SHALL initialize one Razorpay client, and SHALL fail with a clear startup message (not an import-time throw inside a controller) when the keys are missing.

2.4 WHEN a coupon is used THEN the system SHALL validate it server-side against stored coupon records with expiry, usage limits and optional per-user and per-item rules, SHALL record the applied coupon on the purchase, SHALL NOT ship the code list in the frontend bundle, and SHALL return 400 for non-string input.

2.5 WHEN a user applies a coupon THEN the system SHALL preview the discount through `POST /api/payments/validate-coupon` (returning the discounted amount) without creating a Razorpay order, and the single-note page SHALL offer the same coupon input.

2.6 WHEN a purchase completes THEN the system SHALL compute and store `platformFee` (5%) and `creatorShare` (95%) on the purchase, SHALL expose creator earnings, and SHALL report net platform revenue in admin stats.

2.7 WHEN the Creator role is in scope THEN the system SHALL add a `creator` role, creator application and approval flow, creator upload endpoints guarded by RBAC, and an earnings view. Until built, the requirement SHALL be documented as not implemented and not shown in the UI.

2.8 WHEN an admin issues a refund THEN the system SHALL call the Razorpay refund API, SHALL persist the refund fields in the schema, SHALL validate `refundAmount` (positive and not above the paid amount), SHALL revoke access only according to the refund type, and SHALL exclude refunded and failed purchases from the user's purchase list.

2.9 WHEN notes are listed or fetched THEN the system SHALL NOT return `pdfPath` or any file location to clients, SHALL store PDFs as private/authenticated assets, and SHALL deliver the file only through the server after the entitlement check (streaming or a short-lived signed URL).

2.10 WHEN a PDF is requested THEN the system SHALL authenticate with an `Authorization` header or a short-lived single-purpose viewer token (not the login JWT in the URL), SHALL verify that the user exists, is active and entitled, and the note is `active`, SHALL write a per-view log entry (user, note, time, IP), and SHALL return a clear 401 that the viewer handles as an expired session.

2.11 WHEN a user attempts to save or print in the viewer THEN the system SHALL NOT download any file, SHALL NOT claim that an incident was reported unless it is actually sent to the server, SHALL load pdf.js once, and SHALL show an error state when the PDF fails to load.

2.12 WHEN a note is deleted or replaced THEN the system SHALL delete the stored asset from Cloudinary, SHALL remove the note from bundles (or block deletion while it is referenced), and SHALL keep purchase history consistent. The unused `pdfUrl` field SHALL be removed or populated.

2.13 WHEN a note is uploaded or updated THEN the system SHALL verify the file's MIME type and PDF signature, SHALL validate and coerce `price` (finite, non-negative) and `status` (enum), and SHALL provide the documented admin features: draft/publish, PDF replacement, bulk import and note export (or those features SHALL be removed from the UI and docs).

2.14 WHEN a user completes OTP signup and logs in THEN the system SHALL store the password hash exactly once (for example, pass a flag so the pre-save hook does not rehash, or store the plain password only transiently), and login with the original password SHALL succeed.

2.15 WHEN a visitor uses email/password signup THEN the system SHALL mount `/api/otp` (or fold it into `/api/auth`) and the frontend SHALL provide the signup, OTP entry and resend screens, or the OTP code SHALL be removed if Google-only login is the decision.

2.16 WHEN `POST /api/auth/register` is called THEN the system SHALL either be removed or only create an account after OTP verification, SHALL write the `name` field correctly, SHALL lowercase the email, SHALL enforce a password policy, and SHALL return generic errors.

2.17 WHEN OTPs are used THEN the system SHALL generate them with `crypto.randomInt`, store only a hash, limit verification attempts (for example 5), enforce a resend cooldown, keep the original expiry on resend, never log or return the code, avoid revealing whether an email is registered, and define the TTL index once.

2.18 WHEN the server receives requests THEN the system SHALL apply `helmet`, per-route rate limits (login, OTP, coupon, create-order, Google callback) and an explicit JSON body size limit.

2.19 WHEN a banned or deactivated user signs in with Google THEN the system SHALL reject the login with 403 and SHALL NOT change `isActive`, SHALL require `email_verified`, SHALL link accounts only under a defined policy, and SHALL return `isNewUser` so the profile-setup redirect works.

2.20 WHEN `JWT_SECRET` is not set THEN the system SHALL fail fast at startup in every environment (or use one shared helper in every signer and verifier), with no hardcoded fallback secret.

2.21 WHEN `GET /api/auth/me` is called THEN the system SHALL return `id`, `email`, `name`, `role`, `isActive` and the profile summary, SHALL mark `password` as `select: false`, and SHALL support token invalidation (token version or short-lived access tokens with refresh).

2.22 WHEN a login attempt returns 401 THEN the frontend SHALL show the server's error message and SHALL only clear the session and redirect when an authenticated request fails with an expired or invalid token.

2.23 WHEN the admin panel loads THEN `getAdminNotes` and `getAdminTransactions` SHALL populate the real field (`uploadedBy`), and `Admin.tsx` SHALL load each section independently with error handling so one failure does not blank the dashboard.

2.24 WHEN an admin approves, rejects, features or filters pending notes THEN the `Note` schema SHALL include the moderation states (`pending`, `approved`, `rejected` or equivalent), `featured`, `rejectedReason` and edit-tracking fields, and the public API SHALL list only the published state.

2.25 WHEN any admin action changes data (user update, delete, ban, note upload, update, delete, bundle changes, refunds, settings) THEN the system SHALL write an audit log entry with the acting admin, target and a minimal, redacted detail set, and SHALL record the true client IP (with `trust proxy` configured).

2.26 WHEN an admin exports audit logs THEN the system SHALL download the file with an authenticated request (fetch with a bearer token and save the blob), SHALL separate rows with newlines, SHALL quote fields, and SHALL neutralize leading `=`, `+`, `-`, `@` characters.

2.27 WHEN an admin manages users THEN the UI SHALL expose ban/unban, role change, delete and detail views backed by the existing routes, and the backend SHALL validate roles against the allowed set and refuse to demote or delete the last admin.

2.28 WHEN an admin opens any sidebar item THEN the page SHALL render a working section, or the unfinished items (Moderation, Gamification, Admin Access) SHALL be removed from the navigation.

2.29 WHEN an admin creates a notification or edits settings THEN the system SHALL deliver notifications (in-app read endpoint and/or email, with a scheduler for scheduled ones) and SHALL use whitelisted settings keys that the public site actually reads, or these features SHALL be removed.

2.30 WHEN access is checked THEN the system SHALL use one shared entitlement function (free item, direct purchase, or purchased bundle, excluding refunded purchases) in `noteController`, `bundleController`, `paymentController` and `viewerController`.

2.31 WHEN an item is `inactive` THEN the public endpoints SHALL return 404 for non-admins, and `createOrder` and `viewNote` SHALL reject it.

2.32 WHEN query parameters are used THEN the system SHALL accept only string values for filters, SHALL escape user text before building a `$regex` (or use a text index), SHALL cap `limit`, and SHALL support filtering by college, course, semester, subject, title and category as specified.

2.33 WHEN a note page is opened THEN the system SHALL count a view at most once per user/session using an atomic `$inc`, SHALL accept `price: 0` and de-duplicate `noteIds` for bundles, and SHALL allow updating bundle metadata and checking the bundle price against its notes.

2.34 WHEN `/profile-setup` is opened THEN the route SHALL pass the current user and a setter (or the page SHALL read them from context), and SHALL not crash.

2.35 WHEN a profile is saved THEN the frontend SHALL call `updateUserProfile(profile)` with `hobbies` as an array and lowercase `gender` values matching the schema, and the API SHALL return 200/201 with the saved profile.

2.36 WHEN the student dashboard loads THEN it SHALL fetch the profile from `GET /api/profile` and purchases from `GET /api/payments/purchases`, SHALL use the real field names (`itemType` `note`/`bundle`, `_id`, populated `itemId`), SHALL include notes from purchased bundles, SHALL link to `/notes/:id` or `/viewer/:id`, and SHALL use API types instead of the mock `types.ts`.

2.37 WHEN a bundle card or an admin link is clicked THEN it SHALL navigate to an existing route (`/bundles/:id`), and the `/admin/bundles` link SHALL be removed or implemented.

2.38 WHEN a visitor opens an unknown URL THEN the app SHALL render a dedicated 404 page instead of redirecting to Home.

2.39 WHEN a visitor submits the Contact form THEN the system SHALL send the message to a backend endpoint (stored and/or emailed, with validation and rate limiting) and show success or failure based on the response.

2.40 WHEN the project is cleaned up THEN the unused and duplicate files listed in 1.40 SHALL be deleted or consolidated (one `SecurePDFViewer`, no `.backup` files, no unused components, services, config or routes), local `backend/uploads/` PDFs SHALL be removed, and unfinished service stubs SHALL be implemented or deleted.

2.41 WHEN the repository is shared THEN no credential SHALL be present in tracked files; the exposed MongoDB password SHALL be rotated, `makeAdmin.js` SHALL read `MONGODB_URI` and the target email from environment/arguments, and the history SHALL be scrubbed (or the credential treated as burned).

2.42 WHEN the backend starts THEN the environment SHALL be complete and documented in a `.env.example` for both frontend (`VITE_*` only) and backend (server secrets only), the code SHALL use `EMAIL_PORT` and `EMAIL_SECURE`, SHALL keep TLS certificate verification enabled, and the backend SHALL validate required variables at startup.

2.43 WHEN dependencies and scripts are used THEN the root `package.json` SHALL contain only frontend dependencies, `backend/package.json` SHALL drop unused packages and use `nodemon` for `dev`, template leftovers (`GEMINI_API_KEY`, AI Studio README text, `aistudiocdn` importmap) SHALL be removed, and `api.ts` SHALL fail clearly or fall back safely when `VITE_API_URL` is missing.

2.44 WHEN cross-origin requests or errors occur THEN CORS SHALL allow only an explicit origin list, a rejected origin SHALL return 403, client-facing errors SHALL be generic with details only in server logs, `server.js` SHALL separate app creation from `listen`, and all mounted routes SHALL be listed consistently.

### Unchanged Behavior (Regression Prevention)

3.1 WHEN a valid Razorpay payment for the correct item, user and amount is verified THEN the system SHALL CONTINUE TO record the purchase, increment the item's `purchases` counter and unlock the item.

3.2 WHEN a note or bundle price is 0 THEN the system SHALL CONTINUE TO treat it as free and grant access without a purchase.

3.3 WHEN a valid 10%, 20%, 30%, 40% or 50% coupon is applied to a paid item THEN the system SHALL CONTINUE TO charge the correctly rounded discounted amount in paise.

3.4 WHEN an invalid or empty coupon is submitted to `validate-coupon` THEN the system SHALL CONTINUE TO return 400 or 404 as it does today.

3.5 WHEN a user with a completed purchase (direct or via a purchased bundle) opens a PDF THEN the system SHALL CONTINUE TO grant access, and a user without a purchase SHALL CONTINUE TO receive 403.

3.6 WHEN a student logs in with Google and the account is active THEN the system SHALL CONTINUE TO create or reuse the account and return a JWT with the user's role.

3.7 WHEN a user logs in with correct email and password (for accounts created with a single hash) THEN the system SHALL CONTINUE TO receive a JWT, and wrong credentials SHALL CONTINUE TO return the generic "Invalid credentials" message.

3.8 WHEN a non-admin calls any `/api/admin/*` route, or a non-admin calls note or bundle create, update or delete routes THEN the system SHALL CONTINUE TO respond 401 or 403 through `protect` and `admin` middleware.

3.9 WHEN an admin uploads a valid PDF note with all required fields THEN the system SHALL CONTINUE TO create the note, and the admin SHALL CONTINUE TO edit settings, list transactions and create notifications.

3.10 WHEN public visitors browse `GET /api/notes` and `GET /api/bundles` with college, course, semester, subject, free/paid, search and sort filters THEN the system SHALL CONTINUE TO return matching active items, and logged-in users SHALL CONTINUE TO see `hasAccess` flags.

3.11 WHEN a user views the public pages (Home, How It Works, Offers, FAQ, Contact, About, Legal) and the notes and bundles lists THEN the system SHALL CONTINUE TO render them without requiring login, and `NoteView`, `BundleView`, `Dashboard` and `ProfileSetup` SHALL CONTINUE TO require login.

3.12 WHEN an authenticated user creates, reads, updates or deletes their profile through `/api/profile` with valid data THEN the system SHALL CONTINUE TO persist one profile per user.

3.13 WHEN the frontend calls any currently working endpoint (`/auth/login`, `/auth/me`, `/auth/logout`, `/notes`, `/bundles`, `/payments/*`, `/viewer/*`, `/admin/*`) THEN the system SHALL CONTINUE TO use the same paths, methods and response envelope (`success`, resource key) so existing pages keep working while fixes are applied.

3.14 WHEN the `.env` files are not committed THEN they SHALL CONTINUE TO be excluded by `.gitignore`, and `uploads/` SHALL CONTINUE TO be excluded from git and not served statically.
