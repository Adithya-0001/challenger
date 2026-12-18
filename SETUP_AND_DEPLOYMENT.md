# Stride Cloud — Supabase Setup & Deployment Guide

This guide explains how to configure your **Supabase** backend, apply the PostgreSQL schema and Row Level Security (RLS) policies, set up authentication & password reset redirects, and deploy Stride to public HTTPS hosting.

---

## 1. Create Your Supabase Project

1. Sign in to [Supabase](https://supabase.com/dashboard) and click **New Project**.
2. Choose an organization, enter a project name (e.g., `stride-cloud`), set a strong database password, and select your region.
3. Wait for the project database to finish provisioning.
4. Go to **Project Settings -> API** (or **Data API / API Keys**) and copy:
   - **Project URL** (`https://xxxxxxxxxxxx.supabase.co`)
   - **Publishable / anon public key** (`sb_publishable_...` or `eyJ...`)

> **Security Warning:** Never place your `service_role` or secret key in any frontend file, environment variable exposed to browsers, or repository commit.

---

## 2. Execute the Database SQL & RLS Policies

1. Open your Supabase project and navigate to **SQL Editor**.
2. Click **New query**.
3. Open [schema.sql](schema.sql), copy its entire contents, paste into the SQL Editor, and click **Run**.
4. Verify in **Table Editor** that these 5 tables were created with **RLS enabled** (lock icon active):
   - `public.profiles`
   - `public.challenges`
   - `public.daily_completions`
   - `public.daily_reflections`
   - `public.user_preferences`
5. Verify in **Database -> Publications -> supabase_realtime** that all 5 tables are enabled for Realtime updates.

---

## 3. Configure Authentication & Redirect URLs

1. In Supabase Dashboard, go to **Authentication -> Providers -> Email**:
   - Ensure **Email** provider is enabled.
   - Choose whether **Confirm email** is enabled (recommended for production) or disabled (for rapid local testing without email verification).
2. Go to **Authentication -> URL Configuration**:
   - Set **Site URL** to your production HTTPS URL (e.g., `https://your-stride-app.vercel.app`) or your local test URL (`http://localhost:8080`).
   - Under **Redirect URLs**, add every URL where Stride will run (one per line), for example:
     - `http://localhost:5500/**`
     - `http://localhost:8080/**`
     - `https://your-stride-app.vercel.app/**`
     - `https://your-stride-app.netlify.app/**`
3. This ensures both **Email Verification** and **Forgot Password** reset links redirect cleanly back to Stride's password recovery flow.

---

## 4. Configure Frontend Public Credentials

### Option A: Hosting Environment Variables (Recommended for Production)
Set these two environment variables in your hosting provider (Vercel, Netlify, Cloudflare Pages):
- `SUPABASE_URL` = `https://your-project-ref.supabase.co`
- `SUPABASE_ANON_KEY` = `your-public-publishable-or-anon-key`

Set the hosting **Build Command** to:
```bash
node build-config.js
```
And set the **Publish / Output Directory** to `.` (the project root).

### Option B: Direct Local Configuration
For local testing, edit [config.js](config.js) and set the fallback `supabaseUrl` and `supabaseAnonKey` strings (only the public URL and publishable/anon key!).

---

## 5. Deploy to Public HTTPS Hosting

### Vercel
1. Push the repository to GitHub/GitLab/Bitbucket.
2. Import the project in [Vercel](https://vercel.com/new).
3. Framework Preset: **Other**.
4. Build Command: `node build-config.js`
5. Output Directory: `.`
6. Add Environment Variables `SUPABASE_URL` and `SUPABASE_ANON_KEY`, then click **Deploy**.
7. Add your assigned `https://*.vercel.app/**` URL to **Supabase -> Authentication -> URL Configuration -> Redirect URLs**.

### Netlify
1. Import the repository in [Netlify](https://app.netlify.com/).
2. Build Command: `node build-config.js`
3. Publish Directory: `.`
4. Add `SUPABASE_URL` and `SUPABASE_ANON_KEY` under **Site configuration -> Environment variables**, then deploy.
5. Add your `https://*.netlify.app/**` URL to **Supabase Redirect URLs**.

### Cloudflare Pages
1. Connect your repository in **Cloudflare Dashboard -> Workers & Pages -> Create**.
2. Build command: `node build-config.js`
3. Build output directory: `/`
4. Add `SUPABASE_URL` and `SUPABASE_ANON_KEY` in Environment Variables and update **Supabase Redirect URLs**.

---

## 6. How to Verify Multi-User Security & Realtime Sync

1. Open your deployed HTTPS URL in **Browser Window 1** (or regular window) and register **User A**.
2. Create a challenge and write a Day 1 reflection.
3. Open Stride on a **second device** (or **Window 2** in the same profile) logged in as **User A**: verify the challenge, check-ins, and reflections appear automatically and sync live via Realtime.
4. Open an **Incognito/Private Window**, register **User B**, and confirm User B sees an empty account and cannot see or modify any of User A's challenges, completions, or reflections (enforced by PostgreSQL RLS `auth.uid()` policies).
5. To verify LocalStorage migration, place legacy `stride_challenges_v1` / `stride_daily_reflections` data in `localStorage` before logging in, sign in, and confirm the migration prompt imports records into the authenticated account without duplicating existing cloud items.
