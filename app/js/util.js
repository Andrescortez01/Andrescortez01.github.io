export function esc(value) {
  return String(value == null ? "" : value).replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[ch]));
}

export function uid() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return "id-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}

export function nowIso() {
  return new Date().toISOString();
}

export function norm(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

export function clone(value) {
  return structuredClone(value);
}

export function csvCell(value) {
  const text = String(value == null ? "" : value);
  if (/[",\n\r]/.test(text)) return '"' + text.replace(/"/g, '""') + '"';
  return text;
}

export function looksLikeServiceRole(key) {
  const parts = String(key || "").split(".");
  if (parts.length < 2) return false;
  try {
    const pad = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const json = JSON.parse(atob(pad));
    return json.role === "service_role";
  } catch (err) {
    return false;
  }
}

export function friendlyDbError(err) {
  const msg = String((err && err.message) || err || "Something went wrong.");
  if (/relation|schema cache|does not exist/i.test(msg)) {
    return "The database tables are not there yet. In Supabase, open the SQL editor, paste the file supabase/schema.sql, and run it. The setup page has the steps.";
  }
  if (/row-level security|permission denied|jwt/i.test(msg)) {
    return "The database refused this save. Sign out, sign in again, and make sure schema.sql has been run so each teacher only sees their own data.";
  }
  return msg;
}
