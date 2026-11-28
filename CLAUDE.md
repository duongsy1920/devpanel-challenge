# DevPanel paid challenge: rules for the AI agent

Start of every session: if `HANDOFF.md` exists (local only, git-excluded), read it first; update it before the session ends.

Three independent deliverables, one folder each, one branch + PR per part.

| Part | Folder | Branch |
|---|---|---|
| 1. Package a DDEV site and push it to DevPanel | `part1-ddev-devpanel-push/` | `part-1-ddev-devpanel-push` |
| 2. Friendly page for Kong's 503 | `part2-kong-error-page/` | `part-2-kong-error-page` |
| 3. Helm chart for Hindsight on OVH | `part3-hindsight-ovh/` | `part-3-hindsight-ovh` |

## Environment

- Kubernetes: one OVH cluster (`ovh-mks`, shared with other DevPanel apps), two contexts in `~/.kube/config`:
  - `kong@ovh-mks` (user `lb-operator`): namespace `ingress-kong` (Kong). Services, ConfigMaps, Secrets, and get/patch on Deployments; no cluster-scoped kinds.
  - `prod@ovh-mks` (user `prod-deployer`): namespace `prod-2baf2cdd-9762-4a98-82e7-825cfcaf9bfa` (the challenge's apps and Hindsight). Deployments, StatefulSets, Services, Secrets, ConfigMaps, PVCs, Ingresses, NetworkPolicies, ServiceAccounts, Certificates; not KongPlugins.
- DevPanel console: workspace `Sy-Challenge`. DevPanel CLI: `@devpanel/cli` (`devpanel upload`, `devpanel exec`), repo `devpanel/devpanel-node-cli` (private).
- Local: DDEV for Part 1.

## Never

- Never run a command that changes the cluster (`apply`, `create`, `delete`, `patch`, `scale`, `helm install/upgrade/rollback/uninstall`) without first stating the exact command and target context/namespace and getting the user's OK. The cluster is shared with other apps.
- Never touch namespaces other than the two above.
- Never print, log, commit or paste secrets: kubeconfig contents, tokens, API keys, DB passwords. Secrets go into Kubernetes Secrets or local files outside git.
- Never commit database dumps of real sites.
- Never claim something works without running its test.

## Always

- Check the context before any cluster command: `kubectl config current-context`, or pass `--context` explicitly.
- Plan first, then implement in small commits on the part's branch.
- Every part ships: README (install, usage, rollback), tests, a ≤5-minute demo video, and an entry in `AI-NOTES.md`.
- When the AI gets something wrong, record it in `AI-NOTES.md` (what it assumed, how it was caught, the fix).
- Bash scripts use LF line endings (`.gitattributes`).
