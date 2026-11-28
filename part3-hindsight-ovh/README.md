# Part 3: Hindsight on DevPanel's OVH cluster

[Hindsight](https://github.com/vectorize-io/hindsight) is an open-source long-term memory service
for AI agents. This deploys it on DevPanel's OVH Kubernetes cluster as an internet-facing service:
HTTPS through the cluster's Kong, data on OVH block storage (`csi-cinder-high-speed`).

It uses the **official chart as it is** (`oci://ghcr.io/vectorize-io/charts/hindsight`, 1.3.0) and
keeps everything OVH-specific in one values file, so upgrading Hindsight is a new chart version with
the same values. Live at https://hindsight01.devpanel.app.

## Files

| File | What it is |
|---|---|
| `values-ovh.yaml` | Values for the official chart: Ingress, PostgreSQL on Cinder, Secret, LLM, probes, resources, NetworkPolicy |
| `create-secrets.ps1` | Creates the Secret `hindsight-secrets` (LLM key in a hidden prompt, random database password) |
| `test-hindsight.ps1` | End-to-end test through the public URL (12 checks with `-Full`) |

## What the values file sets, and why

| Part | Setting | Why |
|---|---|---|
| Secrets | `existingSecret: hindsight-secrets` | No key or password in git or in the values; the chart injects the Secret into the pods |
| LLM | `anthropic` / `claude-haiku-5-5` | Hindsight calls the LLM on every retain (fact extraction) and reflect: many small calls, so a fast, cheap model. One line to change |
| PostgreSQL | chart's `postgresql.enabled: false` + a pgvector StatefulSet, Service and NetworkPolicy in `extraObjects` | The chart's bundled PostgreSQL writes its password in plain text into the StatefulSet and the database URL. The replacement reads it from the Secret, and the chart's external-database mode does the same for the API. No fork |
| Storage | `storageClassName: csi-cinder-high-speed`, 10Gi, ReadWriteOnce; image pinned `pgvector/pgvector:0.8.0-pg17` | OVH Cinder block storage, as the brief asks |
| Ingress | class `kong`, host `hindsight01.devpanel.app`, `/` to the control plane, `/v1` to the API | DevPanel pointed `hindsight01`/`hindsight02.devpanel.app` at Kong (`51.81.200.179`) |
| HTTPS | `cert-manager.io/cluster-issuer: letsencrypt-prod`, `kubernetes.io/tls-acme: "true"`, TLS secret `hindsight01-tls` | cert-manager issues a Let's Encrypt certificate |
| HTTPS only | `konghq.com/protocols: https`, `konghq.com/https-redirect-status-code: "301"` | Without them plain HTTP served the app |
| Database access | NetworkPolicy: port 5432 only from pods of this release | Nothing else in the namespace can reach the database |
| Startup | API startup probe on `/health/live`, up to 10 minutes | The API downloads its models on the first start; liveness must not kill it meanwhile |
| Resources | Explicit requests/limits for every component | The namespace LimitRange defaults (100m CPU, 256Mi) are far too small for the API |

## Install

Prerequisites: Helm ≥ 3.8 (OCI charts), a kube context for the namespace (here `prod@ovh-mks`).

```powershell
$APP = "<namespace>"
.\create-secrets.ps1 -Namespace $APP          # once; asks for the LLM key in a hidden prompt
helm template hindsight oci://ghcr.io/vectorize-io/charts/hindsight --version 1.3.0 -f values-ovh.yaml   # review
helm install hindsight oci://ghcr.io/vectorize-io/charts/hindsight --version 1.3.0 --kube-context prod@ovh-mks -n $APP -f values-ovh.yaml
kubectl --context prod@ovh-mks -n $APP rollout status deployment hindsight-api --timeout=10m
kubectl --context prod@ovh-mks -n $APP get pods,pvc,certificate,ingress | Select-String hindsight
```

`create-secrets.ps1` keeps an existing database password (PostgreSQL only reads it when its volume
is first initialised) and only replaces the LLM key. `kubectl describe secret hindsight-secrets`
shows the key names and sizes, never the values.

## Use

UI: https://hindsight01.devpanel.app. API, per memory bank:

```powershell
$U = "https://hindsight01.devpanel.app/v1/default/banks/demo"
Invoke-RestMethod -Method Post "$U/memories" -ContentType "application/json" -Body '{"items":[{"content":"..."}]}'   # retain
(Invoke-RestMethod -Method Post "$U/memories/recall" -ContentType "application/json" -Body '{"query":"..."}').results.text
(Invoke-RestMethod -Method Post "$U/reflect" -ContentType "application/json" -Body '{"query":"..."}').text
```

## Test

```powershell
.\test-hindsight.ps1          # read-only on the cluster: pods, storage, HTTPS, redirect, retain/recall/reflect
.\test-hindsight.ps1 -Full    # also deletes the PostgreSQL pod (data must survive) and checks the NetworkPolicy
```

Each run uses a fresh test bank and a random code word, and always deletes the bank at the end. It
calls Kong's IP with `curl --resolve`, so a local DNS problem cannot fail it. On DevPanel all 12
checks pass. Also verified by hand: an outsider pod gets `no response` from PostgreSQL while a pod
with the release's label gets `accepting connections`; the volume's driver is `cinder.csi.openstack.org`.

## Upgrade and rollback

```powershell
helm upgrade hindsight oci://ghcr.io/vectorize-io/charts/hindsight --version 1.3.0 --kube-context prod@ovh-mks -n $APP -f values-ovh.yaml
helm history hindsight --kube-context prod@ovh-mks -n $APP
helm rollback hindsight <revision> --kube-context prod@ovh-mks -n $APP --wait
```

Everything goes through Helm, so a rollback restores every object of the release together. Changes
made with kubectl outside Helm would be lost on the next upgrade.

## Uninstall

```powershell
helm uninstall hindsight --kube-context prod@ovh-mks -n $APP
kubectl --context prod@ovh-mks -n $APP delete pvc data-hindsight-pg-0   # the data; helm does not remove a StatefulSet's PVC
kubectl --context prod@ovh-mks -n $APP delete secret hindsight-secrets hindsight01-tls
```

## Limits and next steps

- **No authentication** (not in the requirements): anyone with the URL can use the UI and API and
  spend the LLM key. Next: Kong `basic-auth`/`key-auth` (needs rights to create KongPlugins) or an
  `oauth2-proxy` container in front of the control plane, which the chart supports. Set a spending
  limit on the key.
- **Backups**: the data survives pod restarts (tested), not the loss of the volume. Next: a nightly
  `pg_dump` CronJob to object storage.
- PostgreSQL is a single pod on a ReadWriteOnce volume: not highly available.
- The API image is about 1.9 GB and downloads its models on every new pod (no model cache volume).
  On the first install it restarted once because it started before the database was ready; an init
  container that waits for PostgreSQL would avoid that.
