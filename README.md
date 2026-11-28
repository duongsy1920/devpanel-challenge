# DevPanel challenge – delivery

Three deliverables for DevPanel, each in its own folder with an installation guide (`INSTALL.md`),
technical notes (`README.md`) and an automated or scripted check. All three were built and verified
on DevPanel's own environment: the DevPanel console and its OVH Kubernetes cluster.

| Part | What it delivers | Verified on DevPanel | Start here |
|---|---|---|---|
| 1. Package a DDEV site and push it to DevPanel | A DDEV add-on: `ddev devpanel-push` packages a local Drupal site (database + files) into its repository and pushes it; DevPanel restores it on deploy. `--replace-remote` publishes local content over a deployed site, with a backup | Empty folder → Drupal in DDEV → GitHub → DevPanel deploy with the same content and image → Webhook CD updates → `--replace-remote` | [part1-ddev-devpanel-push/INSTALL.md](part1-ddev-devpanel-push/INSTALL.md) |
| 2. Friendly page for Kong's 503 | An HTML page Kong shows when a site behind it is down, instead of `failure to get a peer from the ring-balancer`; status stays 503, API clients still get JSON | `test-error-page.ps1`: every check passes; after rollback the page checks fail as expected | [part2-kong-error-page/INSTALL.md](part2-kong-error-page/INSTALL.md) |
| 3. Hindsight on OVH | Hindsight (memory for AI agents) on the OVH cluster at https://hindsight01.devpanel.app: official Helm chart + one OVH values file, HTTPS through Kong, PostgreSQL/pgvector on Cinder storage, secrets out of git | `test-hindsight.ps1 -Full`: 12 checks pass, including data surviving a database restart; Helm upgrade and rollback | [part3-hindsight-ovh/INSTALL.md](part3-hindsight-ovh/INSTALL.md) |

## Repository layout

```
part1-ddev-devpanel-push/   DDEV add-on (also published as github.com/duongsy1920/ddev-devpanel-push, v0.1.0)
part2-kong-error-page/      error.html, Helm values, kubectl patch/unpatch, test script
part3-hindsight-ovh/        Helm values for the official chart, Secret script, test script
AI-NOTES.md                 how AI was used, and every place it was wrong and how that was caught
CLAUDE.md                   the working rules given to the AI agent (safety on the shared cluster)
```

## How the work was done

Each part followed the same loop: read the brief and the real system first (DevPanel console,
cluster permissions, chart templates), write a short plan, implement in small steps, verify every
step on DevPanel before moving on, then document install, use and rollback. Changes to the shared
cluster were always stated as exact commands and approved before running. AI (Claude Code) was used
for research, code and scripts; every claim it made was checked against the real system, and its
mistakes are listed in [AI-NOTES.md](AI-NOTES.md).

Demo videos of each part were delivered separately.

## Environment used

| | |
|---|---|
| DevPanel workspace | `Sy-Challenge` |
| Kubernetes | DevPanel's OVH cluster; contexts `prod@ovh-mks` (app namespace) and `kong@ovh-mks` (`ingress-kong`) |
| Kong | `kong/ingress` chart 0.24.0, Kong 3.9, load balancer `51.81.200.179` |
| Local | Windows 11, DDEV 1.25, PowerShell 5.1, Helm 4, kubectl |
