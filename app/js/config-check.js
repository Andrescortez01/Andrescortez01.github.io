import { SUPABASE_ANON_KEY, SUPABASE_URL } from "../config.js";
import { looksLikeServiceRole } from "./util.js";

export function checkConfig(url = SUPABASE_URL, key = SUPABASE_ANON_KEY) {
  const cleanUrl = String(url || "").trim();
  const cleanKey = String(key || "").trim();
  if (!cleanUrl || !cleanKey) return { ok: false, reason: "blank" };
  if (/YOUR_|paste your|placeholder/i.test(cleanUrl + cleanKey)) return { ok: false, reason: "blank" };
  if (/^sb_secret_/i.test(cleanKey) || looksLikeServiceRole(cleanKey)) return { ok: false, reason: "service_role" };
  if (!/^https:\/\//i.test(cleanUrl)) return { ok: false, reason: "url" };
  return { ok: true, url: cleanUrl.replace(/\/+$/, ""), key: cleanKey };
}
