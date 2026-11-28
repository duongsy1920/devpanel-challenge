# Part 2 – Installation guide: a friendly page instead of Kong's raw 503

What you get: when a site behind the cluster's Kong is down (for example while its container
restarts), browsers see a short HTML page – temporarily unavailable, wait a few minutes, support
contact, automatic refresh – instead of Kong's raw `failure to get a peer from the ring-balancer`.
The status stays 503, and API clients asking for JSON still get Kong's JSON.

Technical background: [README.md](README.md).

## 1. Before you start

| You need | Check |
|---|---|
| `kubectl`, and a context with rights in the `ingress-kong` namespace (here `kong@ovh-mks`): read/patch Deployments, create ConfigMaps | `kubectl --context kong@ovh-mks -n ingress-kong auth can-i patch deployments` → `yes` |
| For the test: a context that may scale one site (here `prod@ovh-mks`), and Windows PowerShell with `curl.exe` | `kubectl --context prod@ovh-mks -n <app namespace> auth can-i patch deployments/scale` → `yes` |
| Optional, to review the Helm change: `helm` with the `kong` repository | `helm repo add kong https://charts.konghq.com` |

Run everything from this folder.

## 2. Install (what I applied with my access)

```powershell
# 1. Back up the gateway before changing it
kubectl --context kong@ovh-mks -n ingress-kong get deployment kong-controller-gateway -o yaml > gateway-before.yaml
# 2. Store the page in the cluster
kubectl --context kong@ovh-mks -n ingress-kong create configmap kong-error-pages --from-file=error.html
# 3. Check the patch on the server without saving it, then apply it
kubectl --context kong@ovh-mks -n ingress-kong patch deployment kong-controller-gateway --patch-file gateway-patch.yaml --dry-run=server
kubectl --context kong@ovh-mks -n ingress-kong patch deployment kong-controller-gateway --patch-file gateway-patch.yaml
# 4. Wait for the new Kong pod (the old one stays until the new one is ready: no downtime)
kubectl --context kong@ovh-mks -n ingress-kong rollout status deployment kong-controller-gateway
```

**Recommended for DevPanel** (an admin with rights on the whole Helm release): create the same
ConfigMap, then apply `values-error-page.yaml` with
`helm upgrade kong-controller kong/ingress --version 0.24.0 -n ingress-kong --reuse-values -f values-error-page.yaml`,
so a later Helm upgrade keeps the page. Review it first with `helm template … -f values-error-page.yaml`.

## 3. Check it worked

Manual check while a site is down:

```powershell
curl.exe -i -H "Accept: text/html" https://<site>.devpanel.app/          # 503 + "This site is temporarily unavailable"
curl.exe -i -H "Accept: application/json" https://<site>.devpanel.app/   # 503 + Kong's JSON
```

Automated test (takes one site down for about a minute and always brings it back):

```powershell
.\test-error-page.ps1                                   # demo site
.\test-error-page.ps1 -Deployment <deployment> -SiteHost <host> -Namespace <ns>
.\test-error-page.ps1 -SkipOutage                       # read-only: only checks the site answers 200
```

Expected: every line `[PASS]` and `All checks passed.` If you scaled the site yourself just before, the test first waits
(up to 3 minutes) for it to answer 200 again.

## 4. Change the page later

Edit `error.html` (a literal `%` must be written `%%`; the two `%s` are Kong's message and request
ID), then:

```powershell
kubectl --context kong@ovh-mks -n ingress-kong create configmap kong-error-pages --from-file=error.html --dry-run=client -o yaml | kubectl --context kong@ovh-mks -n ingress-kong apply -f -
kubectl --context kong@ovh-mks -n ingress-kong rollout restart deployment kong-controller-gateway
```

## 5. Roll back

```powershell
kubectl --context kong@ovh-mks -n ingress-kong patch deployment kong-controller-gateway --patch-file gateway-unpatch.yaml
kubectl --context kong@ovh-mks -n ingress-kong rollout status deployment kong-controller-gateway
kubectl --context kong@ovh-mks -n ingress-kong delete configmap kong-error-pages --ignore-not-found
kubectl --context kong@ovh-mks -n ingress-kong get deployment kong-controller-gateway -o yaml | Select-String KONG_ERROR_TEMPLATE_HTML   # prints nothing = clean
```

`gateway-unpatch.yaml` removes exactly what the patch added, whatever the revision numbers are, and
is safe to run when the page is not installed. `test-error-page.ps1` then fails on the page checks,
which confirms the rollback.

## 6. Common problems

| Symptom | Cause and fix |
|---|---|
| `curl: (6) Could not resolve host` for `*.devpanel.app` | Local DNS problem on this PC; the test script is immune (it calls Kong's IP). For manual curl add `--resolve <host>:443:51.81.200.179` or a hosts-file line |
| Page shows but text is old | Kong reads the file at start: `rollout restart` after changing the ConfigMap |
| Kong pod does not start after the patch | `kubectl describe pod` in `ingress-kong`; usually the ConfigMap is missing – create it, or roll back |
| The page disappeared after someone ran `helm upgrade` | The patch is not in the Helm values: apply `values-error-page.yaml` through Helm |
