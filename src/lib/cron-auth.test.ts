// Run with: npm test (release 0.19, L-31 timer password)
import assert from "node:assert/strict";
import { test } from "node:test";
import { bearer, cronAllowed, isMissingFunction, sameSecret } from "./cron-auth.ts";

const dbWith = (secret: string) => async (token: string) => ({ ok: token === secret });
const noDbPassword = async () => ({ missing: true as const });
const dbDown = async () => ({ failed: true as const });

test("the timer's password is read from the header", () => {
  assert.equal(bearer("Bearer abc123"), "abc123");
  assert.equal(bearer("bearer  abc123 "), "abc123");
  assert.equal(bearer("Basic abc"), null);
  assert.equal(bearer(null), null);
  assert.equal(bearer("Bearer a b"), null);
});

test("secrets compare exactly", () => {
  assert.equal(sameSecret("abc", "abc"), true);
  assert.equal(sameSecret("abc", "abd"), false);
  assert.equal(sameSecret("abc", "abcd"), false);
  assert.equal(sameSecret("", ""), false);
});

test("with the database password: only the right password runs the round", async () => {
  const db = dbWith("x".repeat(64));
  assert.equal(await cronAllowed(`Bearer ${"x".repeat(64)}`, "", db), true);
  assert.equal(await cronAllowed("Bearer wrong", "", db), false);
  assert.equal(await cronAllowed(null, "", db), false);
});

test("a CRON_SECRET in Vercel still works next to the database password", async () => {
  const db = dbWith("x".repeat(64));
  assert.equal(await cronAllowed("Bearer vercel-secret", "vercel-secret", db), true);
  assert.equal(await cronAllowed(`Bearer ${"x".repeat(64)}`, "vercel-secret", db), true);
  assert.equal(await cronAllowed("Bearer other", "vercel-secret", db), false);
});

test("before the database page is run: as before 0.19", async () => {
  assert.equal(await cronAllowed(null, "", noDbPassword), true);
  assert.equal(await cronAllowed(null, "vercel-secret", noDbPassword), false);
  assert.equal(await cronAllowed("Bearer vercel-secret", "vercel-secret", noDbPassword), true);
});

test("if the database can't be asked, nobody runs the round", async () => {
  assert.equal(await cronAllowed("Bearer anything", "", dbDown), false);
  assert.equal(await cronAllowed("Bearer vercel-secret", "vercel-secret", dbDown), true);
});

test("a missing function is told apart from other errors", () => {
  assert.equal(isMissingFunction({ code: "PGRST202" }), true);
  assert.equal(isMissingFunction({ code: "42883" }), true);
  assert.equal(isMissingFunction({ code: "500" }), false);
  assert.equal(isMissingFunction(null), false);
});
