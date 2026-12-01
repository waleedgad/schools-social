# Flaky robot tests B-146, B-143, B-133 (1 Dec 2026)

Branch: claude/project-thread-8c6g94 (from main e5a51e0). Test-only changes; no app or website change. Main NOT touched (needs Waleed's OK).

## Done
- B-146: e2e/fake-meta.mjs now keeps one refusal rule per path (POST /__fail adds, {clear: path} removes, empty body clears all). Cause: publish-safety's afterEach cleared the single shared rule while publish-meta (other worker) had just set its own. publish-safety clears only its own paths.
- B-143: no new product bug. Read syncOptedOut (desktop/src/main.ts ~1062): every send is queued in order and the last choice is always queued, so only a failed last send could end unblurred-or-blocked; that was B-144 (fixed 0.19, retries). A failed send ends BLOCKED, never plain. No change needed; test already prints state on failure.
- B-133: most done in 0.20 (e2e/timing.ts). Now also library-fixes.spec.ts waits for the files instead of fixed 5 s / 4 s pauses. Remaining fixed waits are "nothing happened" checks on purpose.

## Next
- One [full ci] run on the branch; then ask Waleed before fast-forwarding main.

## Result
Full CI green on 9cfb2d6 (Checks run 46723862120, all jobs incl. Mac/Windows). First run e546504 failed only on a tsc type in publish-safety (fixed). Waiting for Waleed's OK to fast-forward main.
