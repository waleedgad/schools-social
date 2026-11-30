# Mac apps for Apple Silicon AND Intel (29 Nov 2026)

Branch: claude/project-thread-oxf5od (from main bd558c9 = 0.18.0). Thread "Build Intel and Apple Silicon Mac apps".

Waleed's rule from 29 Nov: every release gets BOTH Mac apps (Apple Silicon + Intel) plus Windows.

## What changed
- `.github/workflows/mac-release.yml`: matrix arm64 (macos-latest) + x64 (macos-15-intel, real Intel Mac). Each builds, runs the packaged robot test, checks every part is built for that kind of Mac, names files `SchoolSocialHub-Library-<ver>-mac-AppleSilicon.zip` / `-mac-Intel.zip` (+ dmg in artifacts). A last job makes ONE draft release `desktop-v<ver>-mac` with both zips.
- `.github/workflows/checks.yml` package job: added Intel Mac entry (artifact `mac-app-intel`).
- `desktop/scripts/intel-mac-face-engine.sh`: onnxruntime-node has no Intel Mac files after 1.23.2, so the Intel build installs 1.23.2 (no-save) and removes its arm64 files, then `npm test` runs with it. All 4 bundled models load on 1.23.2 (checked). When onnxruntime-node is upgraded, keep this pin for Intel.

## Next
- Run "Mac release" (Actions tab, Run workflow) on the release branch for each version: 0.18 done from this branch; 0.19 gets both once this branch is in main (0.19 branch claude/project-thread-6rnwxy does not touch these workflows).
- Copy zips into /mnt/project-files/versions/.
- Main is fast-forwarded only after Waleed's OK.

## State 30 Nov ~00:45 UTC
- Full Checks green on 72a1cab (run 46327255877), incl. Intel package job.
- Mac release run 46327268297 green: draft release desktop-v0.18.0-mac (https://github.com/waleedgad/schools-social/releases/tag/untagged-07fecb04e5e6512a9d00) holds SchoolSocialHub-Library-0.18.0-mac-AppleSilicon.zip and -mac-Intel.zip; both copied to /mnt/project-files/versions/. Windows 0.18.0 draft untouched.
- 0.19 has no Mac/Windows changes (version stays 0.18.0), so these files are the 0.19 Mac apps too.
- B-143 logged: B-141 robot test failed once on Linux (passed next run).
- Waiting: Waleed's OK to bring this branch into main (workflow-only; 0.19 branch also starts at bd558c9, so whichever goes second merges the other).
