// Who may run the publishing round (/api/cron/publish), release 0.19 (L-31).
// No server-only imports, so the unit test can use it.
//
// The 5-minute timer in the database sends its own password (0026). A
// CRON_SECRET set in Vercel still works too. Until the database has the
// password (0026 not run yet), calls are let through as before, so the
// timer never stops while the update rolls out.

export type DbCheck = { ok: boolean } | { missing: true } | { failed: true };

export function bearer(header: string | null) {
  const m = /^Bearer\s+(\S+)$/i.exec((header ?? "").trim());
  return m ? m[1] : null;
}

// Same length and same letters, without leaking where they differ.
export function sameSecret(a: string, b: string) {
  if (!a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function cronAllowed(header: string | null, envSecret: string, askDb: (token: string) => Promise<DbCheck>) {
  const token = bearer(header);
  const env = envSecret.trim();
  if (token && env && sameSecret(token, env)) return true;
  const db = await askDb(token ?? "");
  if ("ok" in db) return db.ok;
  // The database has no password yet: as before 0.19 (only CRON_SECRET, if set).
  if ("missing" in db) return !env;
  return false;
}

// PostgREST says "no such function" with PGRST202 (or Postgres 42883).
export function isMissingFunction(error: { code?: string } | null | undefined) {
  return error?.code === "PGRST202" || error?.code === "42883";
}
