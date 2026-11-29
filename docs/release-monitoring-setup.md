# Release and monitoring set-up (L-25, L-27; helper 24 Nov 2026, joined in release 0.19 on 29 Nov)

All free tools. release-please (L-28) was left on the helper's branch (bdu646): it needs typed commit messages first.

| File | What it does | When it runs | Needs from Waleed |
|---|---|---|---|
| `.github/workflows/lighthouse.yml` + `lighthouserc.json` | Lighthouse (Apache-2.0) scores the public pages (EN/AR sign-in, sign-up, forgot password) on a phone: speed, accessibility, best practice. Report kept as "lighthouse-report". Warns, never fails. | Monday 04:23 UTC + "Run workflow" | nothing |
| `.github/workflows/health-ping.yml` | Every 30 min checks that schoolsocialhub.seen-marketing.net/en/login and /ar/login answer 200. | every 30 min (main only) | optional: a free healthchecks.io check (period 30 min, grace 30 min), its ping URL saved as repo secret `HEALTHCHECK_URL`, so a missed ping emails him |

Already in place before this (no change): Electron Fuses in `desktop/electron-builder.yml` (runAsNode off, NODE_OPTIONS off, only load from asar; checked by `desktop/e2e/packaged.spec.ts`), ZAP weekly scan (`zap.yml`), CodeQL (`codeql.yml`). Still open: cookie-encryption and asar-integrity fuses after a signed build (L-34), ZAP of signed-in pages (L-35).

## First local Lighthouse run (24 Nov 2026, built site, no database)
Speed 83-89, accessibility 100, best practice 100, SEO 100 on all four pages. Limits: speed warns below 80, accessibility below 95, best practice below 90.

## release-please only works with typed commit messages
It reads the start of each commit message: `feat:` (New), `fix:` (Fixed), `perf:` (Faster), `security:`; `docs:`, `test:`, `ci:`, `chore:` are hidden. Our commits are plain sentences today, so it would find nothing. To use it, code threads start commit messages with one of those words (keep the plain sentence after it, and B-numbers). Note: a pull request opened by the built-in GitHub token does not start the Checks workflow; run Checks on it by hand ("Run workflow") or with `[full ci]` in a follow-up commit.

## Posting-timer monitoring (built in 0.19)
The real risk is "posts silently never go out": Supabase pg_cron calls `/api/cron/publish` every 5 minutes (since 0.19 with the database's own password, so the health ping can't call it). At the end of every round the website pings `HEALTHCHECK_CRON_URL` (a second healthchecks.io check, period 5 min, grace 15 min; 3 s timeout, errors ignored). Owner > Keys lists it as "Timer watch".
