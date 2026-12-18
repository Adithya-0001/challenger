/**
 * Optional static build helper for hosting platforms (Vercel, Netlify, Cloudflare Pages).
 * Generates config.js from SUPABASE_URL and SUPABASE_ANON_KEY environment variables.
 * Never pass SUPABASE_SERVICE_ROLE_KEY here — only public URL and anon/publishable key.
 */
const fs = require("fs");
const path = require("path");

const outPath = path.join(__dirname, "config.js");

let envUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "").trim();
let envAnonKey = (
  process.env.SUPABASE_ANON_KEY ||
  process.env.SUPABASE_PUBLISHABLE_KEY ||
  process.env.VITE_SUPABASE_ANON_KEY ||
  ""
).trim();

// Preserve existing public fallback credentials if hosting environment variables are not provided
if ((!envUrl || !envAnonKey) && fs.existsSync(outPath)) {
  const existing = fs.readFileSync(outPath, "utf8");
  if (!envUrl) {
    const urlMatch = existing.match(/https:\/\/[a-z0-9-]+\.supabase\.co/i);
    if (urlMatch) envUrl = urlMatch[0];
  }
  if (!envAnonKey) {
    const keyMatch = existing.match(/(eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|sb_publishable_[A-Za-z0-9_-]+)/);
    if (keyMatch) envAnonKey = keyMatch[0];
  }
}

const content = `/**
 * Stride Public Cloud Configuration (generated at build time)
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
      ${JSON.stringify(envUrl)},
    supabaseAnonKey:
      injected.supabaseAnonKey ||
      (keyMeta && keyMeta.content.trim()) ||
      ${JSON.stringify(envAnonKey)}
  };
})(window);
`;

fs.writeFileSync(outPath, content, "utf8");
console.log("Generated config.js (configured:", Boolean(envUrl && envAnonKey), ")");
