# SelfWinner

A marketplace for student notes. Students browse notes and bundles, pay with Razorpay and read the purchased PDFs in a protected viewer. Admins manage notes, bundles, coupons, users, refunds, notifications and settings.

- Frontend: React 19 + Vite 6 (repository root). Hosted on Vercel.
- Backend: Node + Express 4 (`backend/`). Hosted on Railway.
- Database: Supabase Postgres, reached directly with `pg`. The app has its own `users` table and its own JWT login. Supabase Auth is not used.
- Files: Supabase Storage, one private bucket for PDFs. Only the backend holds the service-role key. PDFs are served by the backend viewer route, never by a storage URL.

## Run locally

Prerequisite: Node.js 20 or newer.

1. Frontend: `npm install`, copy `.env.example` to `.env.local`, fill it in, then `npm run dev`.
2. Backend: `cd backend`, `npm install`, copy `backend/.env.example` to `backend/.env`, fill it in, then `npm run dev` (or `npm start`).
3. Prepare the database once per Supabase project: `npm run db:migrate`, then `npm run db:storage`, then `npm run db:check` (all in `backend/`).

The server refuses to start and lists every missing variable by name when a required one is empty.

## Scripts

Root (frontend):

| Script | Purpose |
| --- | --- |
| `npm run dev` | Vite dev server |
| `npm run build` | Production build into `dist/` |
| `npm run preview` | Serve the built bundle |
| `npm test` | Frontend tests (vitest, jsdom) |

`backend/`:

| Script | Purpose |
| --- | --- |
| `npm start` / `npm run dev` | Run the API (`node server.js` / nodemon) |
| `npm test` | All backend tests on an embedded Postgres, no Docker needed |
| `npm run test:bug-condition`, `test:preservation`, `test:db` | Test subsets |
| `npm run test:supabase-dev` | Tests against the DEV Supabase project (needs `backend/.env.test`) |
| `npm run db:status` | List applied and pending migrations |
| `npm run db:migrate` | Apply pending migrations to the database in `DATABASE_URL` |
| `npm run db:storage` | Create the private notes bucket |
| `npm run db:check` | Check that every `public` table has RLS enabled with no policies, and that the bucket is private |
| `npm run db:info` | Show connection info |

## Environment variables

Names only. Never commit values. `.env`, `.env.local` and `.env.test` are git-ignored; only `.env.example` files are tracked.

### Vercel (frontend, public)

These are compiled into the browser bundle, so they must never hold a secret. No Supabase variable of any kind goes to Vercel.

| Name | Set in | Public or secret |
| --- | --- | --- |
| `VITE_API_URL` | Vercel (Production, and Preview if used) | Public. The Railway public URL plus `/api` |
| `VITE_GOOGLE_CLIENT_ID` | Vercel | Public |
| `VITE_RAZORPAY_KEY_ID` | Vercel | Public (key id only, never the secret) |
| `VITE_SITE_URL` | Vercel | Public. `https://selfwinner.com`; used for canonical URLs and the sitemap |
| `VITE_ADSENSE_CLIENT` | Vercel | Public. Your `ca-pub-...` id. Leave unset until AdSense approves the site: ads, the account meta tag and `/ads.txt` stay off while it is empty |
| `VITE_ADSENSE_SLOT` | Vercel | Public. Ad unit id, set after approval |
| `VITE_GOOGLE_SITE_VERIFICATION` | Vercel | Public, optional. Adds a Search Console verification meta tag |

`VITE_API_URL` must also be visible to Vercel Functions (the blog, sitemap and media functions in `api/` call the Railway API with it).

### Railway (backend)

Root directory `backend`. Required names are checked at startup by `backend/config/env.js`.

| Name | Required | Public or secret | Notes |
| --- | --- | --- | --- |
| `DATABASE_URL` | yes | Secret | Supabase **session pooler** string, port 5432 |
| `DATABASE_CA_CERT` | no | Public | Path to the Supabase CA certificate, relative to `backend/`. Enables TLS verification |
| `SUPABASE_URL` | yes | Public | `https://<project-ref>.supabase.co`, no path |
| `SUPABASE_SERVICE_ROLE_KEY` | yes | Secret | Server only |
| `SUPABASE_NOTES_BUCKET` | yes | Public | Name of the private bucket |
| `SUPABASE_BLOG_BUCKET` | no | Public | Private bucket for blog images, default `blog-images`. Create it with `node db/setup-storage.js` |
| `JWT_SECRET` | yes | Secret | |
| `RAZORPAY_KEY_ID` | yes | Public | |
| `RAZORPAY_KEY_SECRET` | yes | Secret | |
| `GOOGLE_CLIENT_ID` | yes | Public | Same client as `VITE_GOOGLE_CLIENT_ID` |
| `RESEND_API_KEY` | yes on Railway | Secret | Sends mail over HTTPS. Railway Free, Trial and Hobby block SMTP, so set this there |
| `EMAIL_FROM` | yes | Public | For example `SelfWinner <no-reply@selfwinner.com>`; the domain must be verified in Resend |
| `EMAIL_REPLY_TO` | no | Public | Where replies go, for example `solo.bhavishya@gmail.com` |
| `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_SECURE`, `EMAIL_USER`, `EMAIL_PASSWORD` | only without `RESEND_API_KEY` | `EMAIL_USER` and `EMAIL_PASSWORD` Secret, rest Public | SMTP fallback for local development or a Pro plan |
| `FRONTEND_URL` | yes | Public | Vercel production URL. Comma-separated for previews or a custom domain. CORS allows only these origins |
| `NODE_ENV` | yes | Public | `production` |
| `CONTACT_NOTIFY_EMAIL` | no | Public | Defaults to `EMAIL_REPLY_TO`, then `EMAIL_USER` |
| `EMAIL_IMAGE_BASE_URL` | no | Public | Defaults to `FRONTEND_URL` |
| `PORT` | provided | Public | Set by Railway. The server listens on it (falls back to 5000 locally) |

Do not set `MONGODB_URI` or any `CLOUDINARY_*` variable anywhere. They are no longer used.

### Local only

| Name | Where | Notes |
| --- | --- | --- |
| `backend/.env` | your machine | Same names as the Railway table |
| `.env.local` | your machine | Same names as the Vercel table |
| `backend/.env.test` | your machine | DEV Supabase project, used only by `npm run test:supabase-dev` |

## Deployment

Config files in the repository:

- `vercel.json`: framework Vite, build `npm run build` (client build, SSR build of `entry-server.tsx`, then `scripts/prerender.mjs`), output `dist`. The app uses `BrowserRouter` (`App.tsx`), so links are plain paths such as `/bundles/<id>`; old `/#/path` links are redirected to `/path` by `services/legacyHashRedirect.ts` and an inline script in `index.html`. The nine public pages are prerendered to `dist/<route>/index.html`, `dist/404.html` serves unknown paths with a 404 status, and there is no catch-all rewrite: only client-only routes (`/auth`, `/dashboard`, `/admin`, `/profile-setup`, `/viewer/:id`, `/notes/:id`, `/bundles/:id`) rewrite to `dist/app-shell.html` (noindex). `node scripts/check-prerender.mjs` checks the build output.
- `backend/railway.json`: root directory `backend`, build `npm ci`, start `npm start`, health check `GET /api/health`, restart on failure. Set the service root directory to `backend` in the Railway dashboard. Express uses `trust proxy` = 1 so logs and the rate limiter see the real client IP.

Steps (the ones marked "you" need your accounts and secrets):

1. You: upgrade the Supabase project (Mumbai, `ap-south-1`) from Free to Pro before the production cutover. Free projects pause after about a week of inactivity.
2. You: create the Railway and Vercel projects. Set the root directory of the Railway service to `backend`.
3. You: paste the variables from the tables above into each dashboard.
4. You: add the Vercel domain to the Google OAuth authorized JavaScript origins.
5. You: set the Razorpay live keys, and the webhook if you use one, to the Railway URL.
6. You: confirm the mail provider accepts the Railway egress.
7. You: confirm the proxy depth (real client IP in Railway logs and the audit log). Keep `trust proxy` at 1 if it is right.
8. Production database: apply migrations and the bucket only after an explicit go-ahead, with a production env file you supply: `npm run db:migrate`, `npm run db:storage`, then `npm run db:check` in `backend/`. Nothing in this repository writes to production on its own.
9. Create the first admin: `node makeAdmin.js <email>` in `backend/`, after that user has registered.
10. Deploy, then run the smoke test below.

### Deployment smoke test (staging, then production)

- CORS accepts only the Vercel origin and returns 403 for others.
- The built frontend bundle contains no Supabase key, `DATABASE_URL` or server secret (search `dist/` for them).
- The startup check passes: every `public` table has RLS enabled with no policies, and the notes bucket exists and is private (`npm run db:check`).
- Login and Google sign-in work.
- Buy a test note with Razorpay test keys.
- Open the PDF through the viewer, and confirm no storage location appears in any response.
- Open the admin panel and export the audit log.
- Railway logs show real client IPs and no secrets.

## Blog, SEO and ads

- Routing and crawlable HTML: public pages are prerendered at build time (see Deployment). `/blog`, `/blog/tag/:tag`, `/blog/:slug`, `/sitemap.xml`, `/ads.txt` and `/blog-media/:id` are Vercel Functions in `api/` that read the Railway API at request time (cache 10 s), so a published post appears without a redeploy.
- Blog: admin dashboard, Blog section. Posts are drafts, published, or scheduled (a published post with a future date goes live at that time). The blog ships empty.
- Ads: `components/GoogleAd.tsx` renders only when `VITE_ADSENSE_CLIENT` is set, the visitor accepted cookies (`consent/consentStore.ts`), the path is a blog path (`components/adPolicy.ts`) and the content is long enough (post body of 300 words or more, blog list of 3 posts or more). No AdSense script is in `index.html`.
- Privacy text in `pages/Legal.tsx` is draft text for the owner to review.

### Owner steps

1. Vercel: set `VITE_SITE_URL`; confirm `VITE_API_URL` reaches Functions; deploy; on the preview check `/missing` returns 404 and `/blog` returns HTML.
2. Railway: optionally set `SUPABASE_BLOG_BUCKET`; deploy the backend before or with the frontend.
3. Production database: apply `0005_blog.sql` and create the blog bucket only after you decide to (`node db/migrate.js`, `node db/setup-storage.js`, `node db/check-rls.js`).
4. Search Console: add the property and submit `https://selfwinner.com/sitemap.xml`.
5. Write real, original posts. AdSense reviewers expect useful content.
6. AdSense: add the site, request review. After approval set `VITE_ADSENSE_CLIENT` and `VITE_ADSENSE_SLOT`, check `/ads.txt`, and consider Google's certified consent platform (then retire or adapt the built-in banner).
7. Review the draft privacy text and the contact addresses. The footer phone number (+91 1234567890) is a placeholder that still needs a real value or removal.
## Notes

- Creator role: not implemented. Only `user` and `admin` roles exist.
- PDFs: the Cloudinary PDF import was skipped by decision. Upload fresh PDFs through the admin panel.
- Rollback: revert the deployment commits and redeploy. No data copy is involved.
