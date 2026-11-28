# Part 3 – Installation guide: Hindsight on DevPanel's OVH cluster

What you get: [Hindsight](https://github.com/vectorize-io/hindsight), a long-term memory service for
AI agents, running on the OVH Kubernetes cluster at `https://hindsight01.devpanel.app`: web UI at
`/`, REST API at `/v1`, HTTPS only, data in PostgreSQL with pgvector on OVH block storage.

Technical background and design choices: [README.md](README.md).

## 1. Before you start

| You need | Check |
|---|---|
| `kubectl` and Helm ≥ 3.8 | `helm version` |
| A context for the target namespace that may create Deployments, StatefulSets, Services, Secrets, Ingresses, NetworkPolicies, ServiceAccounts (here `prod@ovh-mks`) | `kubectl --context prod@ovh-mks -n <ns> auth can-i create statefulsets` → `yes` |
| A domain pointed to the cluster's Kong load balancer (`51.81.200.179`) | `Resolve-DnsName hindsight01.devpanel.app` |
| cert-manager in the cluster with the `letsencrypt-prod` ClusterIssuer | (managed by DevPanel) |
| An API key for the LLM provider (Anthropic) | – |

To use another domain, change `hindsight01.devpanel.app` in the Ingress section of
`values-ovh.yaml` (host and TLS).

Run everything from this folder in PowerShell:

```powershell
$APP = "prod-2baf2cdd-9762-4a98-82e7-825cfcaf9bfa"   # target namespace
```

## 2. Create the Secret (once)

```powershell
.\create-secrets.ps1 -Namespace $APP
```

It asks for the API key in a hidden prompt (paste with right-click or Ctrl+Shift+V; nothing shows)
and generates a random database password. Check, without showing the values:

```powershell
kubectl --context prod@ovh-mks -n $APP describe secret hindsight-secrets
# HINDSIGHT_API_LLM_API_KEY: ~106 bytes   postgres-password: 32 bytes
```

If the key shows only a few bytes the paste failed: run the script again (it keeps the password).

## 3. Install

```powershell
helm template hindsight oci://ghcr.io/vectorize-io/charts/hindsight --version 1.3.0 -f values-ovh.yaml | Select-String 'POSTGRES_PASSWORD|DATABASE_URL' -Context 0,3   # optional review: no password in plain text
helm install hindsight oci://ghcr.io/vectorize-io/charts/hindsight --version 1.3.0 --kube-context prod@ovh-mks -n $APP -f values-ovh.yaml
kubectl --context prod@ovh-mks -n $APP rollout status deployment hindsight-api --timeout=10m
kubectl --context prod@ovh-mks -n $APP get pods,pvc,certificate,ingress | Select-String hindsight
```

Expected: three pods `1/1 Running` (api, control-plane, `hindsight-pg-0`), PVC `data-hindsight-pg-0`
`Bound` on `csi-cinder-high-speed`, certificate `hindsight01-tls` `True`, Ingress class `kong`.
The first start can take a few minutes (image download, models download); the API may restart once
while PostgreSQL comes up.

## 4. Use it

- UI: `https://hindsight01.devpanel.app` → Memory banks.
- API (per memory bank):

```powershell
$U = "https://hindsight01.devpanel.app/v1/default/banks/demo"
Invoke-RestMethod -Method Post "$U/memories" -ContentType "application/json" -Body '{"items":[{"content":"Sy is a PHP developer in Vietnam."}]}'   # retain
(Invoke-RestMethod -Method Post "$U/memories/recall" -ContentType "application/json" -Body '{"query":"Who is Sy?"}').results.text
(Invoke-RestMethod -Method Post "$U/reflect" -ContentType "application/json" -Body '{"query":"What do you know about Sy?"}').text
```

## 5. Check it worked

```powershell
.\test-hindsight.ps1          # pods, storage, HTTPS + redirect, retain/recall/reflect (no cluster change)
.\test-hindsight.ps1 -Full    # also restarts PostgreSQL (data must survive) and checks the NetworkPolicy
```

Expected: every line `[PASS]` and `All checks passed.` (12 checks with `-Full`).

## 6. Upgrade and roll back

Change `values-ovh.yaml` (or the chart version), then:

```powershell
helm upgrade hindsight oci://ghcr.io/vectorize-io/charts/hindsight --version 1.3.0 --kube-context prod@ovh-mks -n $APP -f values-ovh.yaml --wait
helm history hindsight --kube-context prod@ovh-mks -n $APP
helm rollback hindsight <revision> --kube-context prod@ovh-mks -n $APP --wait
```

## 7. Uninstall

```powershell
helm uninstall hindsight --kube-context prod@ovh-mks -n $APP
kubectl --context prod@ovh-mks -n $APP delete pvc data-hindsight-pg-0          # deletes the data
kubectl --context prod@ovh-mks -n $APP delete secret hindsight-secrets hindsight01-tls
```

## 8. Common problems

| Symptom | Cause and fix |
|---|---|
| `Invoke-RestMethod`/`curl`: *remote name could not be resolved* | Local DNS problem on this PC: add `51.81.200.179 hindsight01.devpanel.app` to the hosts file (admin); the test script is immune |
| Browser certificate warning right after install | The certificate is still being issued: wait a minute |
| API pod not ready after 10 min | `kubectl logs deploy/hindsight-api`; often the LLM key is wrong (re-run `create-secrets.ps1`, then `kubectl rollout restart deployment hindsight-api`) |
| retain returns an error about the LLM | Wrong or empty API key, or no credit on the key |
| PVC stays `Pending` | The cloud provider could not create the volume (OVH 413 or quota): retry later or ask the cluster admin |
| `helm install` says the release exists | Use `helm upgrade`, or uninstall first |
