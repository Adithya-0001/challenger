/**
 * Stride Public Cloud Configuration
 *
 * Security note:
 * - Only use your Supabase Project URL and public/publishable (anon) key here.
 * - NEVER place your Supabase service_role key or secret keys in frontend files.
 * - For public hosting (Vercel / Netlify / Cloudflare Pages), you can inject
 *   window.__STRIDE_CONFIG__ during build from environment variables
 *   (SUPABASE_URL and SUPABASE_ANON_KEY), or replace the fallback strings below
 *   before deploying.
 */
(function (global) {
  "use strict";

  const injected = global.__STRIDE_CONFIG__ || {};
  const urlMeta = document.querySelector('meta[name="stride-supabase-url"]');
  const keyMeta = document.querySelector('meta[name="stride-supabase-key"]');

  global.STRIDE_CONFIG = {
    supabaseUrl:
      injected.supabaseUrl ||
      (urlMeta && urlMeta.content.trim()) ||
      "https://yrvzxagoqecarrhkpyeh.supabase.co",
    supabaseAnonKey:
      injected.supabaseAnonKey ||
      (keyMeta && keyMeta.content.trim()) ||
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inlydnp4YWdvcWVjYXJyaGtweWVoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTcwNDY3NzMsImV4cCI6MjExMjYyMjc3M30.sjxn-Gd06WlE3EpYbIz1cMIho9ib_xd0UuYrVXV6p-4"
  };
})(window);
