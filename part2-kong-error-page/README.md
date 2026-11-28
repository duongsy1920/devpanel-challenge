# Part 2: a friendly page instead of Kong's raw 503

When a site's container is down (for example while it restarts), the shared Kong in front of every
DevPanel site answers with its raw error: HTTP 503, `failure to get a peer from the ring-balancer`.
This change makes Kong show a small HTML page instead: the site is temporarily unavailable, wait a
few minutes, contact support, and the page refreshes itself.

- The status stays **503**, so monitoring and retries still see the outage.
- Kong picks the format from the `Accept` header: browsers get the page, **API clients still get
  Kong's JSON error**.
- The page is self-contained (inline CSS, no images, fonts or links to load), because the site
  behind Kong is down when it shows.

## Files

| File | What it is |
|---|---|
| `error.html` | The page. Kong fills the two `%s` with its error message and the request ID. A literal percent sign would have to be written `%%`, so the CSS uses no percentages. |
| `values-error-page.yaml` | Helm values for the `kong/ingress` chart: sets `error_template_html` on the gateway and mounts the ConfigMap. This is the change DevPanel should keep, so a later `helm upgrade` does not lose it. |
| `gateway-patch.yaml` | The same change as a strategic merge patch on the `kong-controller-gateway` Deployment only. |
| `gateway-unpatch.yaml` | Removes exactly what the patch adds, whatever the revision numbers are. |
| `test-error-page.ps1` | End-to-end test (Windows PowerShell): takes the site down, checks what Kong answers, always brings the site back. |

## How it works

Request path: DNS → Kong (LoadBalancer `51.81.200.179`) → the site's Ingress (class `kong`) →
Service → Endpoints (the ready pods) → pod. With no ready pod the Endpoints list is empty, Kong has
no upstream target and generates the 503 itself, so the fix belongs in Kong.

The page is stored in the ConfigMap `kong-error-pages` (namespace `ingress-kong`), mounted read-only
at `/kong/error-pages` in the gateway's `proxy` container, and `KONG_ERROR_TEMPLATE_HTML` points to
`/kong/error-pages/error.html`. Kong reads the template when it starts.

## Install

Kong was installed with `helm install kong-controller kong/ingress -n ingress-kong`
(chart `kong/ingress` 0.24.0, Kong 3.9).

**Recommended (DevPanel, with rights on the whole release):**

```bash
kubectl -n ingress-kong create configmap kong-error-pages --from-file=error.html
helm template kong-controller kong/ingress --version 0.24.0 -n ingress-kong -f values-error-page.yaml   # review first
helm upgrade kong-controller kong/ingress --version 0.24.0 -n ingress-kong --reuse-values -f values-error-page.yaml
```

**What I applied (my Kong account may only patch Deployments in `ingress-kong`):** a full
`helm upgrade` also rewrites cluster-scoped objects (ClusterRole, IngressClass,
ValidatingWebhookConfiguration), so I changed only the gateway Deployment:

```powershell
kubectl --context kong@ovh-mks -n ingress-kong get deployment kong-controller-gateway -o yaml > gateway-before.yaml
kubectl --context kong@ovh-mks -n ingress-kong create configmap kong-error-pages --from-file=error.html
kubectl --context kong@ovh-mks -n ingress-kong patch deployment kong-controller-gateway --patch-file gateway-patch.yaml --dry-run=server
kubectl --context kong@ovh-mks -n ingress-kong patch deployment kong-controller-gateway --patch-file gateway-patch.yaml
kubectl --context kong@ovh-mks -n ingress-kong rollout status deployment kong-controller-gateway
```

The rolling update starts the new Kong pod first and removes the old one only when the new one is
ready, so the sites stay up. Helm owns this Deployment: until DevPanel applies
`values-error-page.yaml`, their next `helm upgrade` would remove the patch.

## Usage and checks

```powershell
curl.exe -i -H "Accept: text/html" https://<site>.devpanel.app/          # while the site is down: 503 + the page
curl.exe -i -H "Accept: application/json" https://<site>.devpanel.app/   # 503 + Kong's JSON
.\test-error-page.ps1                    # full test: scales the site to 0 and back to 1
.\test-error-page.ps1 -SkipOutage        # read-only: only checks the site answers 200
```

The test checks: site up before (200); Endpoints empty with 0 pods; browser gets 503, `text/html`,
our text, the wait-a-few-minutes line, the support contact, the auto refresh, Kong's message and
request ID filled in and no `%s` left; API client gets 503 and JSON; site back with 200 at the end.
A `finally` block always scales the site back to 1. It calls Kong's IP with `curl --resolve`, so a
broken local DNS cannot fail it. Parameters (`-Context`, `-Namespace`, `-Deployment`, `-SiteHost`,
`-KongIp`) default to the demo site. On DevPanel every check passes with the change; after a
rollback the checks for our page fail, which shows the test detects the change.

**Changing the page later:** update the ConfigMap, then restart the gateway so it reloads it.

```powershell
kubectl --context kong@ovh-mks -n ingress-kong create configmap kong-error-pages --from-file=error.html --dry-run=client -o yaml | kubectl --context kong@ovh-mks -n ingress-kong apply -f -
kubectl --context kong@ovh-mks -n ingress-kong rollout restart deployment kong-controller-gateway
```

## Rollback

```powershell
kubectl --context kong@ovh-mks -n ingress-kong patch deployment kong-controller-gateway --patch-file gateway-unpatch.yaml
kubectl --context kong@ovh-mks -n ingress-kong rollout status deployment kong-controller-gateway
kubectl --context kong@ovh-mks -n ingress-kong delete configmap kong-error-pages --ignore-not-found
```

`kubectl rollout undo` also works right after the patch, but it only goes back one revision, and
every `rollout restart` creates a revision, so the unpatch file is the reliable way. With Helm:
`helm rollback kong-controller <revision>` and delete the ConfigMap.

## Limits

- Kong uses the template for **every** error it generates, including 404, so the wording is neutral.
- The `kong:3.9` image tag floats: a pod restart moved Kong from 3.9.4 to 3.9.5. Pinning the exact
  tag in the Helm values is recommended.
- Changing the page needs a gateway restart (Kong reads it at start).
