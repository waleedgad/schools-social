// 0.20 (Later L-30): load test on the LOCAL test website. 50 people at once
// for 30 seconds on each of the busy addresses:
//   1. the sign-in page
//   2. an approval link (someone without an account opening a post)
//   3. the address the Mac app asks every few seconds (/api/app "board")
//   4. the publishing timer (/api/cron/publish, with its password)
// Pass = no errors and 95 in 100 answers under the limit (1.5 s).
// No extra library: plain fetch with 50 workers. Refuses any database that
// isn't the local test one.
//   node scripts/load-test.mjs http://localhost:3000 [people] [seconds]
import { createClient } from "@supabase/supabase-js";
import { writeFileSync } from "node:fs";

const base = process.argv[2] ?? "http://localhost:3000";
const people = Number(process.argv[3] ?? 50);
const seconds = Number(process.argv[4] ?? 30);
const LIMIT_MS = 1500;
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
const service = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
if (!/127\.0\.0\.1|localhost/.test(url) || !/localhost|127\.0\.0\.1/.test(base)) {
  console.error("Only for the local test website and database.");
  process.exit(1);
}

// A school with a lead, a post waiting for approval and an approval link.
const admin = createClient(url, service, { auth: { persistSession: false } });
const email = `load-${Date.now()}@test.local`;
const password = "Test-password-123";
const { data: school, error: e1 } = await admin.from("schools").insert({ name: "Load test school" }).select("id").single();
if (e1) throw e1;
const { data: u, error: e2 } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
if (e2) throw e2;
await admin.from("memberships").insert({ school_id: school.id, user_id: u.user.id, role: "comms_lead", full_name: "Load Lead" });
const posts = Array.from({ length: 40 }, (_, i) => ({ school_id: school.id, created_by: u.user.id, status: i % 2 ? "draft" : "in_review", platforms: ["facebook"], caption_ar: `منشور ${i}`, caption_en: `Post ${i}` }));
const { data: made, error: e3 } = await admin.from("posts").insert(posts).select("id");
if (e3) throw e3;
const { data: link, error: e4 } = await admin.from("review_links").insert({ post_id: made[0].id, school_id: school.id, label: "Load test" }).select("token").single();
if (e4) throw e4;
const userDb = createClient(url, anon, { auth: { persistSession: false } });
const { data: session, error: e5 } = await userDb.auth.signInWithPassword({ email, password });
if (e5) throw e5;
const token = session.session.access_token;
const { data: cron } = await admin.rpc("cron_token");
const cronHeaders = process.env.CRON_SECRET ? { authorization: `Bearer ${process.env.CRON_SECRET}` } : cron ? { authorization: `Bearer ${cron}` } : {};

const targets = [
  { name: "Sign-in page", req: () => fetch(`${base}/en/login`) },
  { name: "Approval link", req: () => fetch(`${base}/en/review/${link.token}`) },
  {
    name: "Mac app board (/api/app)",
    req: () => fetch(`${base}/api/app`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ action: "board", locale: "en" }) }),
  },
  { name: "Publishing timer", req: () => fetch(`${base}/api/cron/publish`, { headers: cronHeaders }) },
];

async function run(target) {
  const times = [];
  const errors = new Map();
  const end = Date.now() + seconds * 1000;
  async function worker() {
    while (Date.now() < end) {
      const t0 = performance.now();
      try {
        const r = await target.req();
        await r.arrayBuffer();
        times.push(performance.now() - t0);
        if (r.status >= 400) errors.set(`HTTP ${r.status}`, (errors.get(`HTTP ${r.status}`) ?? 0) + 1);
      } catch (e) {
        times.push(performance.now() - t0);
        const k = String(e?.cause?.code ?? e?.message ?? e);
        errors.set(k, (errors.get(k) ?? 0) + 1);
      }
    }
  }
  await Promise.all(Array.from({ length: people }, worker));
  times.sort((a, b) => a - b);
  const at = (p) => Math.round(times[Math.min(times.length - 1, Math.floor(times.length * p))] ?? 0);
  const errorCount = [...errors.values()].reduce((a, b) => a + b, 0);
  return { name: target.name, answers: times.length, perSecond: Math.round(times.length / seconds), median: at(0.5), p95: at(0.95), slowest: Math.round(times.at(-1) ?? 0), errors: errorCount, errorKinds: Object.fromEntries(errors), pass: errorCount === 0 && at(0.95) <= LIMIT_MS };
}

// Warm up each page once (the first visit builds it).
for (const t of targets) await (await t.req()).arrayBuffer().catch(() => {});
const results = [];
for (const t of targets) {
  const r = await run(t);
  results.push(r);
  console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.name}: ${r.answers} answers (${r.perSecond}/s), middle ${r.median} ms, 95 in 100 under ${r.p95} ms, slowest ${r.slowest} ms, errors ${r.errors} ${r.errors ? JSON.stringify(r.errorKinds) : ""}`);
}
const md = [
  `# Load test: ${people} people at once, ${seconds} s each (limit: no errors, 95 in 100 under ${LIMIT_MS} ms)`,
  "",
  "| Address | Answers | Per second | Middle | 95 in 100 under | Slowest | Errors | Result |",
  "|---|---|---|---|---|---|---|---|",
  ...results.map((r) => `| ${r.name} | ${r.answers} | ${r.perSecond} | ${r.median} ms | ${r.p95} ms | ${r.slowest} ms | ${r.errors} | ${r.pass ? "Pass" : "FAIL"} |`),
].join("\n");
writeFileSync("load-test.md", md + "\n");
await admin.from("schools").delete().eq("id", school.id);
await admin.auth.admin.deleteUser(u.user.id);
process.exit(results.every((r) => r.pass) ? 0 : 1);
