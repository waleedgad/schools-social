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
const browser = await chromium.launch();
const page = await browser.newPage({ baseURL: base });
await page.goto("/en/signup");
await page.getByLabel("Email").first().fill(email);
await page.getByLabel("Password").fill("Test-password-123");
await page.getByRole("button", { name: "Create account" }).click();
await page.waitForURL(/\/en\/onboarding/);
await page.getByLabel(/school name/i).fill("ZAP Test School");
await page.getByLabel(/full name/i).fill("ZAP Lead");
await page.getByRole("button", { name: "Create school" }).click();
await page.waitForURL(/\/en\/(today|setup)/);

const admin = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY ?? "", { auth: { persistSession: false } });
const { data: users } = await admin.auth.admin.listUsers();
const me = users.users.find((u) => u.email === email);
if (me) await admin.from("owners").insert({ user_id: me.id });

const cookies = await page.context().cookies();
writeFileSync("zap-cookie.txt", cookies.map((c) => `${c.name}=${c.value}`).join("; "));
console.log(`Signed in as ${email} (school lead + owner); ${cookies.length} cookies saved.`);
await browser.close();
