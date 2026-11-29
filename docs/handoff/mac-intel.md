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
