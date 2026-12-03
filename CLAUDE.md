# DevPanel paid challenge: context for the AI agent

Start of every session: if `HANDOFF.md` exists (local only, git-excluded), read it first; update it before the session ends.

Hard rules, how each is enforced, and the platform facts they rest on (this file is context; those rules are checked by hooks, a git hook and tests): @INVARIANTS.md

Three independent deliverables, one folder each, one branch + PR per part.

| Part | Folder | Branch |
|---|---|---|
| 1. Package a DDEV site and push it to DevPanel | `part1-ddev-devpanel-push/` | `part-1-ddev-devpanel-push` |
| 2. Friendly page for Kong's 503 | `part2-kong-error-page/` | `part-2-kong-error-page` |
| 3. Helm chart for Hindsight on OVH | `part3-hindsight-ovh/` | `part-3-hindsight-ovh`; own chart: `part3-own-chart` |

## Environment

- Kubernetes: one OVH cluster (`ovh-mks`), shared with other DevPanel apps. Two contexts (F6):
  - `kong@ovh-mks` (user `lb-operator`), namespace `ingress-kong` (Kong): Services, ConfigMaps, Secrets, get/patch Deployments; no cluster-scoped kinds.
  - `prod@ovh-mks` (user `prod-deployer`), namespace `prod-2baf2cdd-9762-4a98-82e7-825cfcaf9bfa` (the challenge's apps and Hindsight): Deployments, StatefulSets, Services, Secrets, ConfigMaps, PVCs, Ingresses, NetworkPolicies, ServiceAccounts, Certificates; not KongPlugins.
- DevPanel console: workspace `Sy-Challenge`. CLI `@devpanel/cli`, repo `devpanel/devpanel-node-cli` (public, F2): `devpanel upload` moves data (F3); `devpanel exec` is not available yet (F1).
- Local: DDEV for Part 1.

## How work is done

- Explain the requirement back before building; plan first; small commits on the part's branch.
- Every part ships: README (install, usage, rollback), tests, a demo video of 5 minutes or less, an entry in `AI-NOTES.md`.
- Before calling anything done, run `/verify` (`tools/check.ps1`) and show its output. Never claim something works without running its test.
- Cluster changes: state the exact command, context and namespace, then wait for the user's OK (guard.js asks).
- When the AI gets something wrong: a row in `AI-NOTES.md` (what it assumed, how it was caught, the fix), then fix the harness: a rule in `INVARIANTS.md`, or a check in guard.js, post-edit.js or check.ps1 with a test that fails first. Show that it now blocks the mistake.

## Windows footguns

- `bash` on PATH is WSL. Scripts and checks run Git Bash (`tools/lib/checks.js` finds it next to git.exe).
- Windows PowerShell 5.1: a bare `--` argument is swallowed (quote it: `'--'`, AI-NOTES #17); native stderr under `$ErrorActionPreference = 'Stop'` becomes a terminating error.
- On Windows a pathspec commit (`git commit -- <paths>`) drops the executable bit (AI-NOTES #6): stage with `git add --chmod=+x`, commit what is staged.
- Bash scripts use LF line endings (`.gitattributes`).
- Git Bash rewrites native-program arguments that look like path lists (`git show origin/main:a/b` becomes `origin\main;a\b`): prefix that one command with `MSYS_NO_PATHCONV=1`.
