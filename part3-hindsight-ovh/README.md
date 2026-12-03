# Part 3: Hindsight on DevPanel's OVH cluster

[Hindsight](https://github.com/vectorize-io/hindsight) is an open-source long-term memory service
for AI agents. This part deploys it on DevPanel's OVH Kubernetes cluster as an internet-facing
service with **our own Helm chart** (`chart/hindsight`): HTTPS through the cluster's Kong, data on
OVH block storage (`csi-cinder-high-speed`), authentication on, every secret from an existing Secret.

Running as release `hindsight2` at https://hindsight02.devpanel.app. Step-by-step install:
[INSTALL.md](INSTALL.md). Chart reference: [chart/hindsight/README.md](chart/hindsight/README.md).

## Files

| File | What it is |
|---|---|
| `chart/hindsight/` | The chart: templates, `values.yaml`, `values.schema.json`, `helm test` pods, `ci/` value sets for lint |
| `values-hindsight2.yaml` | The values of the running install: Secret name, in-cluster PostgreSQL, backup, host |
| `create-secrets.ps1` | Creates the Secret (LLM key in a hidden prompt; random database password, API key and UI access key) |
| `test-hindsight.ps1` | End-to-end test through the public URL (14 checks with `-Full`) |
| `restore-backup.ps1` | Restores the database from a dump of the backup CronJob |
| `values-ovh.yaml` | First delivery: values for the **official** chart. Still what the older release `hindsight` (`hindsight01.devpanel.app`) runs; superseded by the chart |

## Why our own chart

The first delivery was a values file on the official chart (`oci://ghcr.io/vectorize-io/charts/hindsight`
1.3.0). Writing the chart ourselves fixed what a values file could not:

| Official chart 1.3.0 | This chart |
|---|---|
| Loads the whole Secret into the UI pod with `envFrom` (the UI gets the LLM key and the database password) | Each container gets only the keys it needs, one `secretKeyRef` each |
| Bundled PostgreSQL writes its password in plain text into the StatefulSet and the database URL | Password only by `secretKeyRef`; the URL holds `$(POSTGRES_PASSWORD)` |
| No authentication option in the values | `auth.enabled` (default on): API key on the API, login page on the UI |
| PostgreSQL container starts as root | Runs as uid 999 from the start, no capabilities |
| No NetworkPolicy | Database, API and UI each accept only the pods that need them |
| No backup | Optional `pg_dump` CronJob to its own volume, with a tested restore script |

It follows DevPanel's own `basic-hpa` chart, the chart every DevPanel app on this cluster runs, for helpers,
labels and values layout. Values are validated by Helm's `values.schema.json`; `basic-hpa`'s `schema.json`,
which drives the console's form, is not included, because this chart is installed with `helm`.

## What it creates

```mermaid
flowchart LR
  user["Browser or AI agent<br/>on the internet"]
  subgraph ns["The app's namespace on DevPanel's cluster"]
    direction LR
    ing["Ingress hindsight02.devpanel.app<br/>through Kong: HTTPS only,<br/>HTTP gets 301"]
    ui["UI<br/>Deployment → pod<br/>login with the access key"]
    api["API<br/>Deployment → pod<br/>needs the API key"]
    pg[("PostgreSQL + pgvector<br/>StatefulSet → pod<br/>volume on csi-cinder-high-speed")]
    bk["Backup<br/>CronJob: pg_dump once a day<br/>to its own volume"]
    sec["Secret, made before install:<br/>never in the chart or in git"]
  end
  user --> ing
  ing -->|"/"| ui
  ing -->|"/v1"| api
  ui --> api
  api --> pg
  bk --> pg
  sec -.->|"each pod gets only its own keys"| api
  sec -.-> ui
  sec -.-> pg
```

Every arrow goes through a Service, and a NetworkPolicy lets in only these arrows.

For release `hindsight2` with `values-hindsight2.yaml`: 2 Deployments (API, UI), 3 Services, 1
StatefulSet with its volume claim (PostgreSQL + pgvector), 1 Ingress, 3 NetworkPolicies, 1
ServiceAccount, 1 CronJob with its volume claim (backup), and 2 `helm test` pods. One line per
object and why: [chart/hindsight/README.md](chart/hindsight/README.md).

```powershell
helm template hindsight2 .\chart\hindsight -f .\values-hindsight2.yaml | Select-String '^kind:'
```

## Design decisions

| Topic | Decision | Why |
|---|---|---|
| Secrets | Nothing secret in values or git; `secrets.existingSecret` names a Secret made by `create-secrets.ps1` | A render check in the repo's harness fails if the chart ever renders a Secret, a literal secret value, or `envFrom` of a Secret |
| Authentication | Hindsight's own: `ApiKeyTenantExtension` on the API (`Authorization: Bearer <key>`), access key login on the UI | The host is public and every retain/reflect call spends the LLM key. The cluster user cannot create Kong plugins (`kubectl auth can-i create kongplugins` → no), so it is done in the app |
| Database | `postgresql.enabled` (in-cluster pgvector StatefulSet on Cinder) **or** `externalDatabase` (DevPanel's managed PostgreSQL) | DevPanel apps normally use a managed database; in-cluster needs no billed resource for this test |
| Pod security | Every pod: non-root, no privilege escalation, all capabilities dropped, `seccompProfile: RuntimeDefault`, no service-account token | The fields of the Kubernetes Pod Security Standard "restricted" |
| Service links | `enableServiceLinks: false` on every pod | Kubernetes would inject `HINDSIGHT_API_PORT`, `HINDSIGHT_API_SERVICE_HOST`, ... from any Service named `hindsight-api`; Hindsight reads `HINDSIGHT_API_*` as settings (seen on the older release's pod) |
| Network | NetworkPolicies: PostgreSQL ← API and backup job; API ← UI, test pods, Kong's namespace; UI ← test pods, Kong's namespace | The namespace is shared with other apps |
| HTTPS only | `konghq.com/protocols: https` + `konghq.com/https-redirect-status-code: "301"`, cert-manager `letsencrypt-prod` | TLS alone does not stop plain HTTP on Kong (its default answer would be 426) |
| Startup | API startup probe on `/health/live`, up to 10 minutes; an init container waits for the database | A node's first pull of the 1.9 GB API image is slow, and the API must not start before PostgreSQL. (The models are inside the image: 1.8 GB under `/home/hindsight/.cache`, dated with the image build) |
| Labels | Selectors use `name` + `instance` + `component`; the volume claim template carries selector labels only | A chart version bump must not change immutable fields; and the older release's NetworkPolicy selects `app.kubernetes.io/name=hindsight-pg`, which our pods must not carry |

## Test

```powershell
helm test hindsight2 --kube-context prod@ovh-mks -n $APP
.\test-hindsight.ps1 -Release hindsight2 -HostName hindsight02.devpanel.app          # no cluster change
.\test-hindsight.ps1 -Release hindsight2 -HostName hindsight02.devpanel.app -Full    # also deletes the PostgreSQL pod and runs two probe pods
```

`helm test`: the API's `/health` and the UI answer; the API answers 401 without the key and 200
with it; a pod that is not the API gets no answer from PostgreSQL.

`test-hindsight.ps1` calls the public URL (Kong's IP with `curl --resolve`, so local DNS cannot
fail it), reads the API key from the Secret into a temporary header file (never printed), uses a
fresh bank with a random code word and always deletes it. Checks: pods ready, volume Bound on
`csi-cinder-high-speed`, valid certificate, HTTP → 301, **API 401 without the key, UI API 401
without a login**, retain / recall / reflect, and with `-Full`: the fact survives deleting the
database pod, and an outsider pod reaches neither PostgreSQL nor the API.

## Verified on the cluster (1 Dec)

| What | Result |
|---|---|
| `helm test hindsight2` | both test pods `Succeeded` |
| `test-hindsight.ps1 -Full` | 14 of 14 checks pass |
| Public API without / with a wrong / with the right key | 401 / 401 / 200 |
| UI without login; login with the access key | 307 to `/login`; session cookie `HttpOnly` + `Secure`, then 200 |
| MCP endpoint (`/mcp`, inside the cluster) without the key | 401 |
| Probes with authentication on | `/health`, `/health/live` stay 200; pods Ready |
| PostgreSQL as non-root on a **fresh** volume (temporary release) and on the existing one | all processes uid 999, `CapEff` 0, seccomp filter on |
| Outsider pod → API and UI, before / after the NetworkPolicies | 200 and 307 / no connection; Kong still reaches both |
| Backup job | dump written, checked with `pg_restore --list` |
| Restore | retain a fact → backup → delete the bank (recall finds nothing) → `restore-backup.ps1` → recall finds the fact |
| Database password change (steps below) | API back with HTTP 200 |
| Upgrade and rollback | `helm upgrade` then `helm rollback` back to the earlier revision |
| Older release `hindsight` | untouched: `helm history hindsight` still ends on 29 Nov |

Not tested: `externalDatabase` mode is verified by rendering only (`ci/external-db-values.yaml`);
no managed database was created for this.

## Operations

**Upgrade and rollback.** Render before and after to see which objects change, then upgrade:

```powershell
helm template hindsight2 .\chart\hindsight -f .\values-hindsight2.yaml > $env:TEMP\before.yaml   # then change values, render to after.yaml
git --no-pager diff --no-index $env:TEMP\before.yaml $env:TEMP\after.yaml
helm upgrade hindsight2 .\chart\hindsight -f .\values-hindsight2.yaml --kube-context prod@ovh-mks -n $APP --wait
helm history hindsight2 --kube-context prod@ovh-mks -n $APP
helm rollback hindsight2 <revision> --kube-context prod@ovh-mks -n $APP --wait
```

A changed Deployment is a rolling restart. A changed StatefulSet restarts the database; its volume
claim template and selector cannot be changed in place.

**Backup and restore.** With `postgresql.backup.enabled`, a CronJob runs `pg_dump` nightly (02:17
UTC) into the volume `hindsight2-pg-backup`, keeps 7 days, and the volume survives `helm uninstall`.

```powershell
kubectl --context prod@ovh-mks -n $APP create job hindsight2-backup-now --from=cronjob/hindsight2-pg-backup   # a backup right now
.\restore-backup.ps1 -Release hindsight2            # newest dump; asks to type the release name
```

The backup volume is in the same cluster and storage as the database: it protects against a lost
or damaged database volume and against mistakes, not against losing the cluster.

**Change the database password.** PostgreSQL reads `POSTGRES_PASSWORD` only when its volume is
first initialised, so changing the Secret alone would lock the API out. In this order:

1. In the database: `ALTER ROLE hindsight PASSWORD '<new>';` (letters and digits only: the value
   goes into the database URL without encoding).
2. Put the same value under `postgres-password` in the Secret.
3. `kubectl rollout restart deployment hindsight2-api`.

**Rotate the API key or the UI access key.** Change the value in the Secret, then restart both
Deployments (`hindsight2-api`, `hindsight2-control-plane`): pods read the Secret only at start.

**Uninstall.**

```powershell
helm uninstall hindsight2 --kube-context prod@ovh-mks -n $APP
kubectl --context prod@ovh-mks -n $APP delete pvc data-hindsight2-pg-0 hindsight2-pg-backup   # the data and the backups: kept on purpose
kubectl --context prod@ovh-mks -n $APP delete secret hindsight2-secrets hindsight02-tls
```

## Limits

- **One shared key each.** The API key and the UI access key are single shared secrets: no users,
  no roles. Enough to stop strangers spending the LLM key; per-user access needs an identity
  provider in front (for example `oauth2-proxy`).
- **PostgreSQL is a single pod** on a ReadWriteOnce volume: not highly available. For production
  use the `externalDatabase` mode with DevPanel's managed PostgreSQL.
- **Backups stay in the cluster** (see above). Off-site copies need object storage.
- **The older release `hindsight` (hindsight01) still runs the official chart without
  authentication.** It was left untouched on purpose; removing it is DevPanel's call.
- Moving that release onto this chart is not an in-place upgrade (the StatefulSet selectors differ):
  it would be back up, uninstall, install, restore.
