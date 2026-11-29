import { NextResponse, type NextRequest } from "next/server";
import { flushAlerts } from "@/lib/alerts";
import { sendDigests } from "@/lib/digest";
import { refreshMetrics } from "@/lib/metrics";
import { sendPlanWarnings } from "@/lib/plan-warnings";
import { publishDue } from "@/lib/publish";
import { createAdminClient, isAdminConfigured } from "@/lib/supabase/admin";
import { cleanOldWebCopies, cleanUnfinishedUploads, sendComputerOffAlerts } from "@/lib/upkeep";
import { cronAllowed, isMissingFunction } from "@/lib/cron-auth";

// Called every 5 minutes by a Supabase scheduled job (pg_cron), because the
// free Vercel plan only runs its own cron once a day. Calling it early or
// often is harmless: it only posts what is due, and each post only once.
export const maxDuration = 60;
export const dynamic = "force-dynamic";

async function run(request: NextRequest) {
  if (!isAdminConfigured) return NextResponse.json({ error: "SUPABASE_SERVICE_ROLE_KEY missing" }, { status: 500 });
  const admin = createAdminClient();
  // L-31: only the database's timer (its own password, 0026) or a caller
  // with CRON_SECRET may start a round.
  const allowed = await cronAllowed(request.headers.get("authorization"), process.env.CRON_SECRET ?? "", async (token) => {
    const { data, error } = await admin.rpc("cron_token_ok", { p_token: token });
    if (error) return isMissingFunction(error) ? { missing: true } : { failed: true };
    return { ok: data === true };
  });
  if (!allowed) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const published = await publishDue(admin);
  // Alerts kept back during the school's quiet hours.
  // Sunday morning: the principal's weekly digest (once a week).
  const digests = await sendDigests(admin).catch(() => 0);
  const alerts = await flushAlerts(admin).catch(() => 0);
  // Plan ending soon or read-only: once a day at most, per school and person.
  const planWarnings = await sendPlanWarnings(admin).catch(() => 0);
  // A library computer quiet for over a day: one email (once email is set up).
  const computersOff = await sendComputerOffAlerts(admin).catch(() => 0);
  // Web copies over 6 months old and never used: removed, a batch at a time, 01:00-02:00 UTC.
  const cleaned = await cleanOldWebCopies(admin).catch(() => 0);
  // Photographer uploads started over a day ago and never finished (L-33).
  const unfinished = await cleanUnfinishedUploads(admin).catch(() => 0);
  // Results for the analytics page; never let it stop publishing.
  await refreshMetrics(admin).catch(() => null);
  // L-27: tells a free healthchecks.io check "the timer ran", so a timer
  // that stops (posts silently never going out) sends Waleed an email.
  const ping = (process.env.HEALTHCHECK_CRON_URL ?? "").trim();
  if (/^https:\/\//.test(ping)) await fetch(ping, { signal: AbortSignal.timeout(3000) }).catch(() => null);
  return NextResponse.json({ published, alerts, digests, planWarnings, computersOff, cleaned, unfinished });
}

export const GET = run;
export const POST = run;
