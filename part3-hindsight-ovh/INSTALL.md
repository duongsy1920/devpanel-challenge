# Part 3 – Installation guide: Hindsight on DevPanel's OVH cluster

What you get: [Hindsight](https://github.com/vectorize-io/hindsight), a long-term memory service for
AI agents, installed with the chart in `chart/hindsight`: web UI at `/` (login with an access key),
REST API at `/v1` (API key), HTTPS only, data in PostgreSQL with pgvector on OVH block storage.
The example installs release `hindsight2` at `https://hindsight02.devpanel.app`.

Design and test evidence: [README.md](README.md). Chart values: [chart/hindsight/README.md](chart/hindsight/README.md).

## 1. Before you start

| You need | Check |
|---|---|
| `kubectl` and Helm ≥ 3.8 | `helm version` |
| A context for the target namespace that may create Deployments, StatefulSets, Services, Secrets, Ingresses, NetworkPolicies, ServiceAccounts, CronJobs (here `prod@ovh-mks`) | `kubectl --context prod@ovh-mks -n <ns> auth can-i create statefulsets` → `yes` |
| A host name pointed to the cluster's Kong load balancer (`51.81.200.179`) | `nslookup hindsight02.devpanel.app 8.8.8.8` |
| cert-manager in the cluster with the `letsencrypt-prod` ClusterIssuer | (managed by DevPanel) |
| An API key for the LLM provider (Anthropic) | – |

Run everything from this folder in PowerShell:

```powershell
$APP = "prod-2baf2cdd-9762-4a98-82e7-825cfcaf9bfa"   # target namespace
```

For another release name or host: copy `values-hindsight2.yaml`, change `secrets.existingSecret`,
`ingress.host` and `ingress.tlsSecretName`, and use your names below. A release name that contains
`hindsight` is used as the base name of every object.

## 2. Create the Secret (once)

```powershell
.\create-secrets.ps1 -Namespace $APP -Name hindsight2-secrets
```

It asks for the LLM API key in a hidden prompt (paste with right-click or Ctrl+Shift+V; nothing
shows) and generates a random database password, API key and UI access key. Check, without showing
the values:

```powershell
kubectl --context prod@ovh-mks -n $APP describe secret hindsight2-secrets
# HINDSIGHT_API_LLM_API_KEY: ~106 bytes   HINDSIGHT_API_TENANT_API_KEY: 64 bytes
# HINDSIGHT_CP_ACCESS_KEY: 64 bytes       postgres-password: 32 bytes
```

If the LLM key shows only a few bytes the paste failed: run the script again (it keeps the others).

## 3. Install

```powershell
helm template hindsight2 .\chart\hindsight -f .\values-hindsight2.yaml | Select-String '^kind:'     # review what will be created
helm install hindsight2 .\chart\hindsight -f .\values-hindsight2.yaml --kube-context prod@ovh-mks -n $APP --dry-run=server   # the API server checks every object
helm install hindsight2 .\chart\hindsight -f .\values-hindsight2.yaml --kube-context prod@ovh-mks -n $APP --wait --timeout 15m
kubectl --context prod@ovh-mks -n $APP get pods,pvc,certificate,ingress,networkpolicy,cronjob | Select-String hindsight2
```

Expected: three pods `1/1 Running` (`hindsight2-api-…`, `hindsight2-control-plane-…`,
`hindsight2-pg-0`), PVCs `data-hindsight2-pg-0` and `hindsight2-pg-backup` `Bound` on
`csi-cinder-high-speed`, certificate `hindsight02-tls` `True`, Ingress class `kong`, three
NetworkPolicies, one CronJob. Here the install took under a minute; on a node that has never pulled
the 1.9 GB API image it takes a few minutes.

## 4. Use it

UI: open `https://hindsight02.devpanel.app` and paste the access key. Copy it without showing it:

```powershell
[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String((kubectl --context prod@ovh-mks -n $APP get secret hindsight2-secrets -o jsonpath='{.data.HINDSIGHT_CP_ACCESS_KEY}'))) | Set-Clipboard
```

API, per memory bank, with the API key in a header:

```powershell
$key = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String((kubectl --context prod@ovh-mks -n $APP get secret hindsight2-secrets -o jsonpath='{.data.HINDSIGHT_API_TENANT_API_KEY}')))
$H = @{ Authorization = "Bearer $key" }
$U = "https://hindsight02.devpanel.app/v1/default/banks/demo"
Invoke-RestMethod -Method Post "$U/memories" -Headers $H -ContentType "application/json" -Body '{"items":[{"content":"Sy is a PHP developer in Vietnam."}]}'   # retain
(Invoke-RestMethod -Method Post "$U/memories/recall" -Headers $H -ContentType "application/json" -Body '{"query":"Who is Sy?"}').results.text
(Invoke-RestMethod -Method Post "$U/reflect" -Headers $H -ContentType "application/json" -Body '{"query":"What do you know about Sy?"}').text
```

## 5. Check it worked

```powershell
helm test hindsight2 --kube-context prod@ovh-mks -n $APP
.\test-hindsight.ps1 -Release hindsight2 -HostName hindsight02.devpanel.app          # no cluster change
.\test-hindsight.ps1 -Release hindsight2 -HostName hindsight02.devpanel.app -Full    # also restarts PostgreSQL and runs two probe pods
```

Expected: both helm tests `Succeeded`; every line `[PASS]` and `All checks passed.` (14 checks
with `-Full`).

## 6. Operate it

Upgrade and rollback, backup and restore, changing the database password, rotating the keys and
uninstalling are in [README.md](README.md#operations).

## 7. External (managed) PostgreSQL instead of the in-cluster one

Set `postgresql.enabled: false` and `externalDatabase.host`, `port`, `database`, `user`,
`existingSecret`, `passwordKey`, `sslMode`. On DevPanel's managed PostgreSQL the application user
can neither create the pgvector extension nor create tables in schema `public`. Once, as the
**admin** user, in that database:

```sql
CREATE EXTENSION IF NOT EXISTS vector;
GRANT USAGE, CREATE ON SCHEMA public TO <app user>;
```

The password goes into the database URL without encoding: letters and digits only. This mode is
verified by rendering only; no managed database was created for this challenge.

## 8. Common problems

| Symptom | Cause and fix |
|---|---|
| `Invoke-RestMethod`/`curl`: *remote name could not be resolved* | Local DNS problem on this PC: add `51.81.200.179 hindsight02.devpanel.app` to the hosts file (admin); the test script is immune |
| API answers 401 `Invalid API key` | No or wrong `Authorization: Bearer` header: take the key from the Secret (section 4) |
| UI shows the login page again | Wrong access key, or the key in the Secret was changed without restarting `hindsight2-control-plane` |
| Browser certificate warning right after install | The certificate is still being issued: wait a minute |
| `helm install` fails with *secrets.existingSecret is required* / *No database* / *ingress.host is required* | The values file is missing that setting; the message names it |
| `helm install` fails on the schema (*additional properties not allowed*) | A values key the chart does not know (for example one from the official chart) |
| API pod not ready | `kubectl logs deploy/hindsight2-api`; the init container `wait-for-database` shows whether PostgreSQL is reachable |
| retain returns an error about the LLM | Wrong or empty LLM key, or no credit: re-run `create-secrets.ps1`, then `kubectl rollout restart deployment hindsight2-api` |
| API cannot log in to PostgreSQL after a Secret change | The password was changed in the Secret only: see README, *Change the database password* |
| PVC stays `Pending` | The cloud provider could not create the volume (quota): retry later or ask the cluster admin |
