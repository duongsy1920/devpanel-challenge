# hindsight chart

Runs [Hindsight](https://github.com/vectorize-io/hindsight) 1.3.0 (long-term memory for AI agents)
on DevPanel's OVH cluster. Written for this project, following DevPanel's `basic-hpa` chart for helpers,
labels and values layout. Values are validated by Helm's `values.schema.json`; `basic-hpa`'s `schema.json`,
which drives the console's form, is not included: this chart is installed with `helm`. How to install it on DevPanel and how it
was tested: [../../README.md](../../README.md) and [../../INSTALL.md](../../INSTALL.md).

## What it creates (release `hindsight2`)

| Object | Name | Notes |
|---|---|---|
| ServiceAccount | `hindsight2` | No API token mounted: no pod calls the Kubernetes API |
| Deployment + Service | `hindsight2-api` (8888) | LLM key, database password and API key each by `secretKeyRef`; an init container waits for the database; startup probe up to 10 minutes |
| Deployment + Service | `hindsight2-control-plane` (3000) | Web UI. Gets only the API key and its own access key; never the LLM key or the database password |
| Ingress | `hindsight2` | Class `kong`, cert-manager `letsencrypt-prod`, HTTPS only (HTTP → 301); `/` to the UI, `/v1` to the API |
| NetworkPolicy ×2 | `hindsight2-api`, `hindsight2-control-plane` | `networkPolicy.enabled`: the API accepts the UI, the test pods and the ingress controller's namespace; the UI accepts the test pods and the ingress controller's namespace |
| StatefulSet + Service | `hindsight2-pg` (5432) | `postgresql.enabled`: pgvector 0.8.0-pg17 as uid 999, PVC `data-hindsight2-pg-0` on `csi-cinder-high-speed` |
| NetworkPolicy | `hindsight2-pg` | `postgresql.enabled`: port 5432 open to this release's API pods (and its backup job) only |
| CronJob + PVC | `hindsight2-pg-backup` | `postgresql.backup.enabled`: nightly `pg_dump` to its own volume, 7 days kept; the PVC survives `helm uninstall` |
| Test pods | `hindsight2-test-connection`, `hindsight2-test-db-isolation` | `helm test`: API `/health` and the UI answer; the API answers 401 without the key and 200 with it; a non-API pod gets no answer from PostgreSQL |

A release whose name contains `hindsight` uses it as the base name; any other gets
`<release>-hindsight-*`.

Every pod: non-root, no privilege escalation, all capabilities dropped, `seccompProfile:
RuntimeDefault`, and `enableServiceLinks: false` (the Services of the namespace would otherwise
inject `HINDSIGHT_API_*` variables, which Hindsight reads as settings).

## Secrets

Nothing secret goes in values. `secrets.existingSecret` names an existing Secret:

| Key (default name) | Read by | Value setting |
|---|---|---|
| `HINDSIGHT_API_LLM_API_KEY` | API | `secrets.llmApiKeyKey` |
| `postgres-password` | PostgreSQL (first start only), API, backup job | `postgresql.passwordKey` |
| `HINDSIGHT_API_TENANT_API_KEY` | API (checks it), UI and API clients (send it) | `auth.apiKeyKey` |
| `HINDSIGHT_CP_ACCESS_KEY` | UI (login page) | `auth.uiAccessKeyKey` |

The database password is placed into the database URL without encoding, so it must be URL-safe.
`../../create-secrets.ps1` generates all of them except the LLM key.

## Authentication

`auth.enabled: true` (default) turns on Hindsight's own mechanisms: the API requires
`Authorization: Bearer <API key>` on `/v1` and `/mcp` (`/health*` stays open for the probes), and the
UI asks for the access key and keeps a session cookie. With `auth.enabled: false` anyone who can
reach the URL can use both and spend the LLM key.

## Database: exactly one of

- **In-cluster** (`postgresql.enabled: true`): PostgreSQL with pgvector in a StatefulSet. Its data
  outlives `helm uninstall` (the PVC is kept). Optional scheduled backup: `postgresql.backup`.
- **External** (`externalDatabase.host`, plus `port`, `database`, `user`, `existingSecret`,
  `passwordKey`, `sslMode`): for DevPanel's managed PostgreSQL. There the application user can
  neither create the pgvector extension nor create tables in schema `public`, which Hindsight's
  migrations need. **Once, as the admin user, in that database:**

  ```sql
  CREATE EXTENSION IF NOT EXISTS vector;
  GRANT USAGE, CREATE ON SCHEMA public TO <app user>;
  ```

  This mode is verified by rendering only (`ci/external-db-values.yaml`): no managed database was
  available to test against. The chart cannot restrict who reaches an external database.

## Main values

| Key | Default | |
|---|---|---|
| `secrets.existingSecret` | `""` | Required |
| `auth.enabled` | `true` | API key on the API, access key on the UI |
| `api.env` | provider `anthropic`, model `claude-haiku-5-5` | Plain settings only; secret-like names are refused by the schema |
| `api.image.image` / `controlPlane.image.image` | `ghcr.io/vectorize-io/hindsight-{api,control-plane}:1.3.0` | |
| `api.resources` | 500m / 1Gi, limits 2 / 3Gi | The API uses about 1.25 Gi at rest |
| `ingress.host` | `""` | Required when `ingress.enabled` |
| `ingress.tlsSecretName` | `<fullname>-tls` | |
| `networkPolicy.enabled` / `.ingressNamespace` | `true` / `ingress-kong` | Policies for the API and the UI |
| `postgresql.enabled` | `false` | |
| `postgresql.persistence` | `csi-cinder-high-speed`, `10Gi` | |
| `postgresql.securityContext` | uid/gid 999, non-root, no capabilities | |
| `postgresql.networkPolicy.enabled` | `true` | |
| `postgresql.backup.enabled` | `false` | `schedule` `17 2 * * *` (UTC), `retentionDays` 7, `persistence` 5Gi |
| `externalDatabase.*` | see above | |
| `podAdditionalLabels` | `{}` | `app.kubernetes.io/*` refused: those labels select pods |

All keys and their types: `values.yaml` and `values.schema.json` (Helm enforces the schema; unknown
keys are refused).
