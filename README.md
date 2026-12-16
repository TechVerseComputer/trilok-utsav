# Trilok Utsav 2027 — Trilok Heights CHS

Web app (installable on phones) for the society's **Annual Gathering & Satyanarayan Puja, 26 January 2027**.
Marathi by default, one tap to switch to English. Costs ₹0 to run.

## What it does

**Members** (sign in with Gmail):
- Fill profile: name, mobile, building/wing, flat number.
- Pay the **₹1,100 per-flat donation**: scan the society QR in any UPI app, then enter the transaction ID (UTR). The committee confirms it.
- Give names for **Satyanarayan Puja, Solo Dance, Group Dance, Singing, Student Felicitation** (closes automatically after the last date, 10 Jan 2027).
- See the status of their payment and each entry.

**Home page** (public): programme schedule with timings, theme, games, rules, notices, donation QR, live count of flats paid.

**Admin panel** (`/admin/`):
- **Payments** — verify / reject UPI payments (with a reason), record cash payments, list of flats **not paid** with phone numbers, Excel (CSV) download.
- **Sign-ups** — confirm / reject entries, filter by type, Excel download.
- **Programme** — add/edit/delete schedule items (with time), games, rules and notices, in English + Marathi. Changes show on the home page immediately.
- **Settings** — programme date, last date for names, donation amount, UPI ID, venue, theme line, committee contact, upload the payment QR image.
- **Members** — everyone who signed up, payment status, make/remove admins.

## Stack (all free)

| Part | Service |
|---|---|
| Website | Astro static site on **Vercel** or **Cloudflare Pages** (free) |
| Database, Gmail login, QR image storage | **Supabase** free tier |
| Payments | Society's own UPI QR + transaction ID check by admin (0% fee) |

Security is in the database (Row Level Security, `docs/schema.sql`): members read/write only their own rows; only `role = 'admin'` can verify payments or edit content.

## One-time setup

1. **Supabase** → New project (region: Mumbai) → SQL Editor → paste and run `docs/schema.sql`.
2. **Google sign-in**: Supabase → Authentication → Providers → Google → enable, and paste a Google OAuth Client ID/secret
   (Google Cloud Console → APIs & Services → Credentials → OAuth client, type *Web*; authorised redirect URI = the callback URL Supabase shows).
   Supabase → Authentication → URL Configuration: Site URL = your site address; add `http://localhost:4330/**` for testing.
3. Copy Project URL and anon/publishable key (Project Settings → API) into `.env` (see `.env.example`).
4. **Deploy**: push to GitHub → import in Vercel (framework: Astro). The Supabase keys are already in `src/lib/supabase.ts` (env vars override them). Update `site` in `astro.config.mjs` to the real address.
5. Open the site, sign in once, then in the SQL Editor make yourself admin:
   `update profiles set role = 'admin' where email = 'you@gmail.com';`
6. In **Admin → Settings**: upload the QR image, check dates/amount, add the committee contact. Adjust the schedule timings in **Admin → Programme**.
7. **Keep-alive**: GitHub repo → Settings → Secrets → Actions: add `SUPABASE_URL` and `SUPABASE_ANON_KEY`. The daily workflow stops the free project from pausing.

## Run locally

```
npm install
npm run dev      # http://localhost:4321 (or 4330 via .claude/launch.json)
npm test         # database rules (in-memory Postgres) + helper tests
npm run build
```

## Notes

- The starting schedule timings in `docs/schema.sql` are placeholders — set the real ones in Admin → Programme.
- A flat with several family members signed in may pay once; the admin sees flat numbers on every payment and can reject a duplicate.
