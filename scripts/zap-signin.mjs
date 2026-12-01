// 0.20 (Later L-35): signs a new member in on the LOCAL test website so the
// ZAP scanner can visit the pages behind sign-in. Creates a school (as the
// robot tests do), makes the same person the owner too (so Owner pages are
// scanned), and writes the browser's cookies as one "Cookie:" header value
// to zap-cookie.txt. Refuses anything that isn't the local test database.
//   node scripts/zap-signin.mjs http://localhost:3000
import { chromium } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { writeFileSync } from "node:fs";

const base = process.argv[2] ?? "http://localhost:3000";
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
if (!/127\.0\.0\.1|localhost/.test(url) || !/localhost|127\.0\.0\.1/.test(base)) {
  console.error("Only for the local test website and database.");
  process.exit(1);
}
const email = `zap-${Date.now()}@test.local`;
const password = "Test-password-123";
// School, lead and owner made with the server key, as the robot tests do.
const admin = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY ?? "", { auth: { persistSession: false } });
const { data: school, error: e1 } = await admin.from("schools").insert({ name: "ZAP Test School" }).select("id").single();
if (e1) throw e1;
const { data: u, error: e2 } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
if (e2) throw e2;
await admin.from("memberships").insert({ school_id: school.id, user_id: u.user.id, role: "comms_lead", full_name: "ZAP Lead" });
await admin.from("owners").insert({ user_id: u.user.id });

const browser = await chromium.launch();
const page = await browser.newPage({ baseURL: base });
await page.goto("/en/login");
await page.getByLabel("Email").first().fill(email);
await page.getByLabel("Password").fill(password);
await page.getByRole("button", { name: "Sign in" }).first().click();
await page.waitForURL(/\/en\/(today|setup|owner)/);

const cookies = await page.context().cookies();
writeFileSync("zap-cookie.txt", cookies.map((c) => `${c.name}=${c.value}`).join("; "));
console.log(`Signed in as ${email} (school lead + owner); ${cookies.length} cookies saved.`);
await browser.close();
