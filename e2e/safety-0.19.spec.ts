import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import sharp from "sharp";
import { cronHeaders, newSchool, watchErrors } from "./helpers";

// Release 0.19, the last items of the 17 Nov security review:
// L-31 the publishing timer needs the database's own password;
// L-32 a WhatsApp number belongs to one school, a face question only shows
//      the same school's photo;
// L-33 photographer uploads that were never finished are cleared after a day.
test.skip(!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY, "no test database");
test.beforeEach(({}, info) => test.skip(info.project.name !== "desktop", "runs once, not per screen size"));

const admin = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });

async function schoolOf(email: string) {
  const db = admin();
  const { data: users } = await db.auth.admin.listUsers({ perPage: 1000 });
  const userId = users.users.find((u) => u.email === email)!.id;
  const { data: m } = await db.from("memberships").select("school_id").eq("user_id", userId).single();
  return { userId, schoolId: m!.school_id as string };
}

test("L-31: only the database timer's password starts a publishing round", async ({ request }) => {
  expect((await request.post("/api/cron/publish")).status()).toBe(401);
  expect((await request.get("/api/cron/publish", { headers: { authorization: "Bearer not-the-password" } })).status()).toBe(401);
  const headers = await cronHeaders();
  expect(headers.authorization?.length).toBeGreaterThan(40);
  const ok = await request.post("/api/cron/publish", { headers });
  expect(ok.status()).toBe(200);
  expect(await ok.json()).toHaveProperty("published");
  // The timer job itself sends the password, read from the database.
  const { data: job } = await admin().rpc("cron_token_ok", { p_token: headers.authorization!.slice(7) });
  expect(job).toBe(true);
});

test("L-32: a WhatsApp number can't be linked to two schools", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const errors = watchErrors(page);
  const phoneId = `9${Date.now()}`.slice(0, 15);
  // School A links the number first.
  const a = await browser.newPage();
  const aEmail = await newSchool(a, "wa-a");
  const A = await schoolOf(aEmail);
  await admin().from("memberships").update({ role: "admin" }).eq("user_id", A.userId);
  await a.goto("/en/settings?tab=connections");
  await a.getByLabel("WhatsApp phone number ID").fill(phoneId);
  await a.getByRole("button", { name: "Save" }).click();
  await expect(a.getByText("Saved")).toBeVisible();
  await a.close();
  // School B types the same number: a plain message, and nothing moves.
  const bEmail = await newSchool(page, "wa-b");
  const B = await schoolOf(bEmail);
  await admin().from("memberships").update({ role: "admin" }).eq("user_id", B.userId);
  await page.goto("/en/settings?tab=connections");
  await page.getByLabel("WhatsApp phone number ID").fill(phoneId);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("This WhatsApp number is already linked to another school")).toBeVisible();
  const owners = await admin().from("school_integrations").select("school_id").eq("whatsapp_phone_id", phoneId);
  expect(owners.data!.map((r) => r.school_id)).toEqual([A.schoolId]);
  await page.screenshot({ path: test.info().outputPath("whatsapp-taken-en.png"), fullPage: true });
  await page.goto("/ar/settings?tab=connections&error=whatsappTaken");
  await expect(page.getByText("رقم واتساب هذا مرتبط بمدرسة أخرى بالفعل")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("whatsapp-taken-ar.png"), fullPage: true });
  // A different number still saves.
  await page.goto("/en/settings?tab=connections");
  await page.getByLabel("WhatsApp phone number ID").fill(`8${phoneId.slice(1)}`);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved")).toBeVisible();
  expect(errors).toEqual([]);
});

test("L-32: a face question can only use the same school's photo", async ({ page }) => {
  test.setTimeout(90_000);
  const db = admin();
  const A = await schoolOf(await newSchool(page, "fc-a"));
  await page.context().clearCookies();
  const B = await schoolOf(await newSchool(page, "fc-b"));
  const { data: photo } = await db.from("photos").insert({ school_id: A.schoolId, source: "desktop", storage_path: `${A.schoolId}/fc-${Date.now()}.jpg` }).select("id").single();
  const row = (school: string, mac: number) => ({ school_id: school, mac_id: mac, photo_id: photo!.id, box: [0, 0, 10, 10], student_code: "S1" });
  const other = await db.from("face_checks").insert(row(B.schoolId, 1));
  expect(other.error?.message).toContain("another school");
  const own = await db.from("face_checks").insert(row(A.schoolId, 1));
  expect(own.error).toBeNull();
});

test("L-33: photographer uploads never finished are cleared after a day, finished ones stay", async ({ page, request }) => {
  test.setTimeout(150_000);
  const db = admin();
  const S = await schoolOf(await newSchool(page, "slots"));
  const { data: ev } = await db.from("events").insert({ school_id: S.schoolId, title: "Sports day", event_date: "2026-11-20" }).select("id").single();
  const { data: link } = await db.from("upload_links").insert({ school_id: S.schoolId, event_id: ev!.id, label: "Photographer" }).select("id, token").single();
  const jpg = await sharp({ create: { width: 1200, height: 800, channels: 3, background: { r: 200, g: 90, b: 40 } } }).jpeg().toBuffer();
  await page.context().clearCookies();
  await page.goto(`/en/p/${link!.token}`);
  const input = page.locator('input[type="file"]');

  // 1. Finished: the slot is crossed off and the photo saved.
  await input.setInputFiles({ name: "finished.jpg", mimeType: "image/jpeg", buffer: jpg });
  await expect.poll(async () => (await db.from("photos").select("id").eq("school_id", S.schoolId).eq("source", "photographer")).data?.length ?? 0, { timeout: 30_000 }).toBe(1);
  const { data: finished } = await db.from("photos").select("id, storage_path").eq("school_id", S.schoolId).eq("source", "photographer").single();
  await expect.poll(async () => (await db.from("upload_slots").select("photo_id").eq("school_id", S.schoolId)).data?.length ?? -1).toBe(0);

  // 2. Never finished: the files reach storage, but the page is closed before "finish".
  let actions = 0;
  await page.route("**/en/p/**", async (route) => {
    if (route.request().method() === "POST" && route.request().headers()["next-action"] && ++actions > 1) return route.abort();
    return route.continue();
  });
  await input.setInputFiles({ name: "unfinished.jpg", mimeType: "image/jpeg", buffer: jpg });
  await expect.poll(async () => (await db.from("upload_slots").select("photo_id").eq("school_id", S.schoolId)).data?.length ?? 0, { timeout: 30_000 }).toBe(1);
  const { data: slot } = await db.from("upload_slots").select("photo_id, path, thumb").eq("school_id", S.schoolId).single();
  await expect.poll(async () => (await db.storage.from("photos").exists(slot!.path)).data, { timeout: 30_000 }).toBe(true);
  await page.unroute("**/en/p/**");

  // A round today leaves it (less than a day old).
  expect((await request.post("/api/cron/publish", { headers: await cronHeaders() })).ok()).toBe(true);
  expect((await db.storage.from("photos").exists(slot!.path)).data).toBe(true);

  // Two days later: cleared; the finished photo is untouched.
  await db.from("upload_slots").update({ created_at: new Date(Date.now() - 2 * 86400_000).toISOString() }).eq("photo_id", slot!.photo_id);
  // Another test's round may be running at the same moment; the next round always clears it.
  const rounds: unknown[] = [];
  await expect
    .poll(async () => {
      const res = await request.post("/api/cron/publish", { headers: await cronHeaders() });
      rounds.push(res.ok() ? await res.json() : res.status());
      return (await db.storage.from("photos").exists(slot!.path)).data;
    }, { timeout: 30_000, message: "the unfinished upload is cleared by a timer round" })
    .toBe(false);
  expect((await db.storage.from("photos").exists(slot!.thumb)).data).toBe(false);
  expect((await db.from("upload_slots").select("photo_id").eq("photo_id", slot!.photo_id)).data).toEqual([]);
  expect((await db.storage.from("photos").exists(finished!.storage_path as string)).data).toBe(true);
});
