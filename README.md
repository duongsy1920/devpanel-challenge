# DevPanel challenge – delivery

Three deliverables for DevPanel, each in its own folder with an installation guide (`INSTALL.md`),
technical notes (`README.md`) and an automated or scripted check. All three were built and verified
on DevPanel's own environment: the DevPanel console and its OVH Kubernetes cluster.

| Part | What it delivers | Verified on DevPanel | Start here |
|---|---|---|---|
| 1. Package a DDEV site and push it to DevPanel | A DDEV add-on. `ddev devpanel-push` pushes code only: the database and files never go into git. `--data` loads the local database and files into an app with an empty database; `--replace` replaces a deployed site's content after backing up its database and files. Data travels with `devpanel upload`, and an importer in the repository is started through the console's Command webhook | Plain push deploys code only; `--data` refuses a database that has tables; `--replace` asks for the typed host, backs up, imports; from outside, the status file and the uploaded dump answer 404 and the webhook 401 without the right token; a backup restored | [part1-ddev-devpanel-push/INSTALL.md](part1-ddev-devpanel-push/INSTALL.md) |
| 2. Friendly page for Kong's 503 | An HTML page Kong shows when a site behind it is down, instead of `failure to get a peer from the ring-balancer`; status stays 503, API clients still get JSON | `test-error-page.ps1`: every check passes; after rollback the page checks fail as expected | [part2-kong-error-page/INSTALL.md](part2-kong-error-page/INSTALL.md) |
| 3. Hindsight on OVH | Hindsight (memory for AI agents) on the OVH cluster with our own Helm chart, modelled on DevPanel's `basic-hpa` chart: release `hindsight2` at https://hindsight02.devpanel.app, HTTPS through Kong, authentication on, PostgreSQL/pgvector on Cinder storage with a nightly backup, each container gets only its own secret keys, secrets out of git | `helm test`: both test pods pass; `test-hindsight.ps1 -Full`: 14 of 14 checks pass through the public URL; a backup restored; Helm upgrade and rollback | [part3-hindsight-ovh/INSTALL.md](part3-hindsight-ovh/INSTALL.md) |

## Repository layout

```
part1-ddev-devpanel-push/   DDEV add-on, its importer and offline tests
part2-kong-error-page/      error.html, Helm values, kubectl patch/unpatch, test script
part3-hindsight-ovh/        our Helm chart for Hindsight, Secret script, test and restore scripts
AI-NOTES.md                 how I work with the AI (diagrams), and every place it was wrong
CLAUDE.md                   context for the AI agent; imports INVARIANTS.md
INVARIANTS.md               hard rules and what enforces each; platform facts with source and date
.claude/                    the agent's permissions and hooks (guard.js, post-edit.js), /verify skill
.githooks/                  pre-commit: no dumps, no secrets, no oversized files
tools/                      check.ps1, the single verify entry point, and the harness tests
```

## How the work was done

Each part followed the same loop: read the brief and the real system first (DevPanel console,
cluster permissions, chart templates), write a short plan, implement in small steps, verify every
step on DevPanel before moving on, then document install, use and rollback. Changes to the shared
cluster were always stated as exact commands and approved before running. AI (Claude Code) was used
for research, code and scripts, inside a harness: rules with what enforces them, hooks, a git
pre-commit hook and one verify entry point (`tools/check.ps1`). Every claim it made was checked
against the real system; [AI-NOTES.md](AI-NOTES.md) shows the loop and lists its mistakes.

Demo videos of each part were delivered separately.

## Environment used

| | |
|---|---|
| DevPanel workspace | `Sy-Challenge` |
| Kubernetes | DevPanel's OVH cluster; contexts `prod@ovh-mks` (app namespace) and `kong@ovh-mks` (`ingress-kong`) |
| Kong | `kong/ingress` chart 0.24.0, Kong 3.9, load balancer `51.81.200.179` |
| Local | Windows 11, DDEV 1.25, PowerShell 5.1, Git Bash, Node.js, Helm 4, kubectl, DevPanel CLI |
