---
name: verify
description: Run the repo's single verify entry point, tools/check.ps1, and report its PASS/FAIL lines. Use before saying any change is done, before a commit, and after editing scripts, Helm values or the harness.
---

Run from the repo root:

    powershell -NoProfile -ExecutionPolicy Bypass -File tools/check.ps1

Report the PASS/FAIL lines as printed, and the last line.

- Every FAIL line ends with its fix (`-> ...`). Fix the cause and run it again; the work is not done while anything fails.
- Never edit `tools/**`, `.claude/**`, `.githooks/**`, `INVARIANTS.md` or `CLAUDE.md` to make a check pass without the user's OK (INVARIANTS I6).
- The live tests (`part*/test-*.ps1`) change the cluster and are not part of this check: run them only with the user's OK (I3).
