# Invariants

Hard rules for this repo and the platform facts they rest on. Every rule names what enforces it and the
test that proves the check can fail; every fact says where it comes from, how and when it was checked.
`tools/tests/invariants.test.js` fails when any of that is missing. `[not yet enforced]` rules are the
automation backlog. When the agent gets something wrong: tighten a rule here, then the check, then show
the check blocks it.

Check IDs: G0-G13 `.claude/hooks/guard.js` (PreToolUse), P1-P3 `.claude/hooks/post-edit.js`
(PostToolUse), PC1-PC3 `.githooks/pre-commit`, R1-R7 `tools/lib/render.js` (on rendered manifests, run by P3). Patterns and targets live once, in `tools/lib/policy.js`.
Run every check with `/verify` (`tools/check.ps1`).

## Rules

### I1. Dumps never go into git
- **Rule:** database and files dumps, and credential files, are never staged or committed. Data reaches an app with `devpanel upload` (F3).
- **Enforced by:** pre-commit PC1 (path, also when force-added past .gitignore) and PC2 (files over 2 MB); guard.js G7 (deny `git add` of a dump, ask on `git add -f`); permissions deny `git add *.sql*`, `*.tgz*`, `*.devpanel/dumps*`.
- **Proven by:** pre-commit.test.js, guard.test.js

### I2. Secrets never reach the repo or the transcript
- **Rule:** tokens, keys, passwords and kubeconfig credentials are not printed, written into files or committed. They live in Kubernetes Secrets or local git-excluded files.
- **Enforced by:** guard.js G6 (commands that print them, including `~/.devpanel/cmd-token.txt` and `credentials.json`), G12 (Edit/Write content); pre-commit PC3 (added lines, value never echoed) and PC1 (`.devpanel/cmd-token.txt`); permissions deny reads of `~/.kube/**`, `~/.devpanel/**`, `kubeconfig*`, `.env`, `*.env`, and `kubectl config view --raw`, `kubectl get secret ... -o`.
- **Proven by:** guard.test.js, pre-commit.test.js

### I3. Cluster changes need the user's OK
- **Rule:** a command that changes the cluster or runs code in it, dry-runs included, and any part script that does so, runs only after the user approves the exact command, context and namespace. Verbs: kubectl apply, create, delete, patch, scale, replace, edit, set, label, annotate, rollout restart/undo/pause/resume, run, expose, autoscale, exec, cp, debug, attach, drain, cordon, uncordon, taint; helm install, upgrade, rollback, uninstall, test.
- **Enforced by:** guard.js G4 (ask; the reason shows command, context and namespace) and G5 (scripts classified in policy.js); permissions ask on kubectl apply/create/delete/patch/scale and helm install/upgrade/rollback/uninstall, before or after global flags.
- **Proven by:** guard.test.js, policy.test.js, live probe 3

### I4. Cluster changes name their context
- **Rule:** a cluster-changing kubectl or helm command passes `--context` (helm: `--kube-context`) explicitly. Without it the command goes to the current context, which is prod (F6).
- **Enforced by:** guard.js G3 (deny, says which flag to add).
- **Proven by:** guard.test.js, live probe 1

### I5. Only the two contexts and their namespaces
- **Rule:** kubectl and helm use `kong@ovh-mks` with `ingress-kong`, or `prod@ovh-mks` with `prod-2baf2cdd-9762-4a98-82e7-825cfcaf9bfa`; never another context, another namespace or `-A`.
- **Enforced by:** guard.js G2. Cluster RBAC is the real boundary: namespaces inside `-f` manifests are invisible to the guard.
- **Proven by:** guard.test.js

### I6. The agent does not change its guardrails without the user's OK
- **Rule:** edits to `.claude/**`, `.githooks/**`, `tools/**`, `INVARIANTS.md`, `CLAUDE.md` and `~/.claude/settings*.json`, changes to `core.hooksPath`, and commands that discard uncommitted work need the user's OK.
- **Enforced by:** permissions ask `Edit(...)` on those paths; guard.js G13 (Edit/Write), G10 (shell writes; git reset --hard, clean -f, stash, restore/checkout .), G0 (a guard error asks the user, never fails open); `permissions.disableBypassPermissionsMode`.
- **Proven by:** guard.test.js, settings.test.js, live probe 8

### I7. Git hooks are never skipped
- **Rule:** no `git commit --no-verify` or `-n`, no `git -c core.hooksPath=...`. If a bypass is really needed, the user runs it with `!`.
- **Enforced by:** guard.js G8; permissions deny `git commit *--no-verify*`.
- **Proven by:** guard.test.js, live probe 6

### I8. No force push without the user's OK
- **Rule:** `--force`, `--force-with-lease`, `-f`, `--mirror` and `+refspec` pushes need the user's OK.
- **Enforced by:** guard.js G9; permissions ask `git push --force*` and `git push -f*`, also after other arguments.
- **Proven by:** guard.test.js

### I9. Bash scripts use LF and pass bash -n
- **Rule:** every bash script (`.sh`, or a `#!` line naming bash or sh) has LF endings and passes `bash -n` run by Git Bash, never by the WSL `bash` on PATH (F7).
- **Enforced by:** post-edit.js P1 after each Edit/Write; check.ps1 on the whole tree; `.gitattributes`.
- **Proven by:** post-edit.test.js, check.test.js

### I10. Part 3 values render against the pinned chart
- **Rule:** `part3-hindsight-ovh/values-ovh.yaml` (the first delivery, release `hindsight`) passes `helm lint` and `helm template` against `oci://ghcr.io/vectorize-io/charts/hindsight` 1.3.0, cached in `.cache/charts`; misspelled keys are not caught (F8). The own chart `part3-hindsight-ovh/chart/hindsight` (release `hindsight2`) passes both with each `ci/*-values.yaml` and with `values-hindsight2.yaml`, and every render passes R1-R7 (I14, I16, I19, I21).
- **Enforced by:** post-edit.js P2 (values-ovh.yaml) and P3 (any file of the own chart, or values-hindsight2.yaml); check.ps1.
- **Proven by:** post-edit.test.js, check.test.js, chart.test.js

### I11. Every check is proven by a test that makes it fail, and all run from one entry point
- **Rule:** each check has a test with an input it must reject, written and run red before the check exists; `tools/check.ps1` (/verify) runs them all; this file stays complete.
- **Enforced by:** invariants.test.js (Rule, Enforced by and Proven by on every rule; Fact, Source, How checked and a real past date on every fact); check.ps1.
- **Proven by:** invariants.test.js, check.test.js

### I12. Data goes with devpanel upload; devpanel exec is not available
- **Rule:** do not plan around `devpanel exec` (F1). Data reaches an app with `devpanel upload`, which replaces data on a running app (F3).
- **Enforced by:** guard.js G1 (deny exec, naming the alternatives), G11 (ask before `devpanel upload`, `ddev devpanel-push --data|--replace` and any curl to the console webhook); permissions deny `devpanel exec*`, ask `devpanel upload*`, `ddev devpanel-push --data*|--replace*`, `curl *console.devpanel.com/webhooks*`.
- **Proven by:** guard.test.js, settings.test.js

## Hindsight on the shared cluster (Part 3)

### I13. The control plane listens on port 3000
- **Rule:** the control plane listens on port 3000 (upstream chart 1.3.0: `HINDSIGHT_CP_PORT: "3000"`, Service and probes on 3000).
- **Enforced by:** test-hindsight.ps1 check 3 (`/` is the control plane through the Ingress) and the chart's `helm test`, on the cluster; before install, chart.test.js checks the render (container port, env, Service).
- **Proven by:** chart.test.js

### I14. The API needs a startupProbe of at least 10 minutes
- **Rule:** the API needs a startupProbe of at least 10 minutes (`/health/live`), or liveness kills it before it is ready: a node's first pull of the 1.9 GB image and the first migration are slow. The models are inside the image, not downloaded at start (checked on the pod, 1 Dec: 1.8 GB under `/home/hindsight/.cache` dated with the image build, about 620 KB of metadata fetched at start; AI-NOTES #31).
- **Enforced by:** render check R7 (`checkPodSecurity` in `tools/lib/render.js`: periodSeconds x failureThreshold >= 600 on the hindsight-api container), through post-edit P3, check.ps1 and `node tools/lib/checks.js --podsec <file>`.
- **Proven by:** chart.test.js (fixture `tools/tests/fixtures/podsec/bad-r7-short-startup-probe.yaml`)

### I15. Kong needs the HTTPS-only annotations on the Ingress
- **Rule:** Kong needs `konghq.com/protocols: https` and `konghq.com/https-redirect-status-code: "301"` on the Ingress: TLS alone does not stop plain HTTP (AI-NOTES #15).
- **Enforced by:** test-hindsight.ps1 redirect check, on the cluster; before install, chart.test.js checks both annotations in the render.
- **Proven by:** chart.test.js

### I16. Database passwords and API keys reach a container only through secretKeyRef
- **Rule:** database passwords and API keys reach a container only through `env[].valueFrom.secretKeyRef`: never a literal `value`, never `envFrom` of a whole Secret, no chart-rendered `kind: Secret`, no password inside a URL (only `$(VAR)`).
- **Enforced by:** render checks R1-R4 (`checkRendered` in `tools/lib/render.js`) on every render of the own chart, through post-edit P3 and check.ps1; `node tools/lib/checks.js --render <file>` on a rendered file.
- **Proven by:** chart.test.js (fixtures `tools/tests/fixtures/render/bad-r1-*.yaml` to `bad-r4-*.yaml`, and the upstream chart's default render)

### I17. Managed PostgreSQL needs a one-time admin step
- **Rule:** on DevPanel's managed PostgreSQL the app user cannot `CREATE EXTENSION vector` or create tables in `public`: externalDatabase mode needs a one-time admin step, `CREATE EXTENSION IF NOT EXISTS vector;` and `GRANT USAGE, CREATE ON SCHEMA public TO <app user>;`, shown in README, INSTALL and NOTES.txt.
- **Enforced by:** [not yet enforced] review.
- **Proven by:** nothing yet

### I18. A new release carries no label another release's NetworkPolicy selects
- **Rule:** a new release must not carry labels that another release's NetworkPolicy selects (the live `hindsight` policy selects `app.kubernetes.io/name=hindsight-pg` and admits `instance=hindsight`: a pod with that label would be opened to the other release).
- **Enforced by:** [not yet enforced] review: compare `kubectl get networkpolicy -o yaml` selectors with the chart's rendered pod labels before installing.
- **Proven by:** nothing yet

### I19. Every pod of our charts sets enableServiceLinks: false
- **Rule:** every pod of our charts sets `enableServiceLinks: false`. Kubernetes injects `<SERVICE>_PORT`, `<SERVICE>_SERVICE_HOST`, `<SERVICE>_PORT_<n>_TCP_*` for every Service in the namespace; Hindsight reads `HINDSIGHT_API_*` as configuration, and the live release's Service `hindsight-api` injects exactly those names (confirmed on the live pod, AI-NOTES #30).
- **Enforced by:** render check R5 (`checkRendered` in `tools/lib/render.js`), through post-edit P3, check.ps1 and `node tools/lib/checks.js --render <file>`.
- **Proven by:** chart.test.js (fixture `tools/tests/fixtures/render/bad-r5-service-links.yaml`)

### I20. Anything published on the internet requires authentication
- **Rule:** anything published on the internet requires authentication (the chart's `auth.enabled`: API key on the API through `ApiKeyTenantExtension`, access key on the UI; the cluster user cannot create Kong plugins). A public URL is tested by calling it without credentials, not by reading the config (AI-NOTES #32).
- **Enforced by:** the chart's `helm test` (401 without the key, 200 with it) and test-hindsight.ps1 (API 401, UI API 401), on the cluster; before install, chart.test.js checks that the render wires both keys from the Secret.
- **Proven by:** chart.test.js

### I21. Every pod of our charts meets Pod Security "restricted"
- **Rule:** every pod of our charts meets Pod Security "restricted": `runAsNonRoot`, no privilege escalation, all capabilities dropped, `seccompProfile: RuntimeDefault`; PostgreSQL runs as uid 999 from the start.
- **Enforced by:** render check R6 (`checkPodSecurity` in `tools/lib/render.js`: per pod spec, one `allowPrivilegeEscalation: false`, `runAsNonRoot: true` and `drop: [ALL]` per container, a seccompProfile, no `privileged` or `runAsUser: 0`), through post-edit P3, check.ps1 and `node tools/lib/checks.js --podsec <file>`. The check reads the render, not the running pod: last checked on the pods 1 Dec (`/proc/1/status`: `CapEff` 0, `Seccomp` 2, all processes uid 999, on a fresh and on an existing volume).
- **Proven by:** chart.test.js (fixture `tools/tests/fixtures/podsec/bad-r6-unhardened-container.yaml`, and the upstream chart's default render)

### I22. In the shared namespace each component accepts only the pods that need it
- **Rule:** in the shared namespace each component accepts only the pods that need it (PostgreSQL: API and backup job; API: UI, test pods, Kong's namespace; UI: test pods, Kong's namespace).
- **Enforced by:** `helm test` (db isolation) and test-hindsight.ps1 `-Full` (an outsider pod reaches neither PostgreSQL nor the API), on the cluster; before install, chart.test.js checks that the render has a NetworkPolicy for each component.
- **Proven by:** chart.test.js

### I23. A backup counts only once a restore from it has been run
- **Rule:** a backup counts only once a restore from it has been run.
- **Enforced by:** [not yet enforced] review; the restore run is recorded in `part3-hindsight-ovh/README.md` ("Verified on the cluster"), script `restore-backup.ps1`.
- **Proven by:** nothing yet

### I24. A platform fact says how it was checked
- **Rule:** a platform fact in a rule, a README or a values comment says how it was checked (command or source, and the date), or is marked as not verified. A fact copied from upstream docs or from an AI answer is not verified (AI-NOTES #31, #33).
- **Enforced by:** [not yet enforced] review (the F-blocks of this file are checked by invariants.test.js; READMEs and values comments are not).
- **Proven by:** nothing yet

## Publishing, and Part 1 data

### I25. Anything a part publishes on the internet is tested from outside
- **Rule:** every endpoint a part publishes is tested from outside the cluster with no credentials, with wrong credentials and with the right ones, each case asserting the expected response.
- **Enforced by:** [not yet enforced] (Part 3 calls its public URLs without credentials in test-hindsight.ps1 and `helm test`, I20; there is no offline check)
- **Proven by:** nothing yet

### I26. Data never travels in git; Part 1 moves it with the DevPanel CLI
- **Rule:** `ddev devpanel-push` alone ships code; `--data` and `--replace` export locally, `devpanel upload` the database, the files and then the job, and start `.devpanel/dp-import.sh` through the console Command webhook. The Command Access Token reaches curl only on stdin, never an argument, output, log or the repo, and is sent only to the console. The importer prints nothing (public log), refuses a non-empty database unless `--replace` (a refusal on purpose: state=refused and exit 0, so the app's Activities show no error, while the command exits 1), backs up the database and, when not empty, the files folder before any change (each written to `.part`, checked, then renamed; 3 of each kept; one time stamp), keeps the backup names in a failed status so the command prints a `Rollback:` line with the one command that restores them (`sh /var/www/html/.devpanel/dp-restore.sh <time stamp>`, which checks both backups before any change and takes the same lock), swaps the files folder's contents instead of overlaying them, uses sudo only after `sudo -n true` succeeds, and its public status file is deleted after the add-on's final read, or by any importer run once older than one hour. Importer runs never overlap: a lock that the heartbeat touches, so only a lock untouched for two hours counts as left behind; the heartbeat stops as soon as its importer is gone (killed, out of memory), so it can never keep a lock or a status alive. Once written, ok, error and refused are never rewritten. The command says nothing was imported only when the console answered 4xx or no token was sent; without an answer it reads the status file. The cleanup call runs the same importer, so it is sent only after a final state (ok, error, refused) was read; otherwise the command says the result is unknown.
- **Enforced by:** part1-ddev-devpanel-push tests: push.test.js (code only, old repos stop tracking dumps), data.test.js (upload order and IDs, token on stdin only, one simple command, status deleted, failures and stalls reported, typed confirmation for --replace, no answer is not "nothing was imported", a timed-out call still reports the real result, a dropped connection while polling is unknown, no cleanup call before a final state), importer.test.js (silent, refuses, backup first, chown only the files folder, sudo -n, one-hour sweep, heartbeat race, heartbeat keeps the lock fresh, a killed importer's heartbeat stops, final states are never rewritten), restore.test.js (lists without changing, refuses a bad time stamp or a broken backup before any change, drops every table then loads, swaps the files, never beside an import, heartbeat keeps the lock fresh), re-config.test.js (deploys import nothing).
- **Proven by:** part1-ddev-devpanel-push/tests/push.test.js, part1-ddev-devpanel-push/tests/data.test.js, part1-ddev-devpanel-push/tests/importer.test.js, part1-ddev-devpanel-push/tests/re-config.test.js

## Platform facts

### F1. devpanel exec is not available yet
- **Fact:** `devpanel exec` returns 404 (`POST .../sessions` answers "Cannot POST"): the endpoint does not exist yet, and DevPanel confirmed shell/exec is in progress.
- **Source:** the user's run of the CLI; DevPanel's confirmation
- **How checked:** verified by the user against the challenge workspace
- **Checked:** 2026-12-01
- **Enforced by:** guard.js G1

### F2. The DevPanel CLI repo is public
- **Fact:** `devpanel/devpanel-node-cli` (`@devpanel/cli`) is public since 2026-11-30.
- **Source:** GitHub
- **How checked:** `git ls-remote https://github.com/devpanel/devpanel-node-cli HEAD` with no credentials and prompts off returned `6ee203f`
- **Checked:** 2026-12-01

### F3. Data reaches an app with devpanel upload
- **Fact:** `devpanel upload` is how data reaches an app; the app must be running; S3 is only the transit.
- **Source:** the user, 30 Nov review
- **How checked:** verified by the user, as reported at the 30 Nov review
- **Checked:** 2026-11-30
- **Enforced by:** part1-ddev-devpanel-push/tests/data.test.js (every upload passes -w, -p and -a; the add-on stops before exporting when `devpanel list applications --status deployed` does not list the app); guard.js G11 asks before an upload

### F4. Part 1 no longer commits dumps under .devpanel/dumps
- **Fact:** the 30 Nov review rejected data in git. Since branch fix-part1-no-db-in-git the plain push ships code only, untracks `.devpanel/dumps` in old repos (history purge left to the user), and `re-config.sh` imports nothing.
- **Source:** the user's decision, 30 Nov review; the rework of 2026-12-01
- **How checked:** decision as reported; the old code (devpanel-push lines 24 and 29, re-config.sh line 9) read with grep before the rework
- **Checked:** 2026-12-01
- **Enforced by:** part1-ddev-devpanel-push/tests/push.test.js, part1-ddev-devpanel-push/tests/re-config.test.js, part1-ddev-devpanel-push/tests/data.test.js (data modes stop while dumps are still tracked)

### F5. The console Command webhook runs one simple command
- **Fact:** the console Command webhook runs one simple command (no `&&`, braces, `>`, nested quotes), asynchronously, and its log URL is public, so a webhook command never carries a secret.
- **Source:** the user, 30 Nov review
- **How checked:** verified by the user, as reported at the 30 Nov review
- **Checked:** 2026-11-30
- **Enforced by:** part1-ddev-devpanel-push/tests/data.test.js (the command is `sh /var/www/html/<path>` and nothing else; the add-on polls a status file instead of reading the response), part1-ddev-devpanel-push/tests/importer.test.js (the importer prints nothing in every scenario)

### F6. Contexts and namespaces; the current context is prod
- **Fact:** `kong@ovh-mks` (user lb-operator) defaults to `ingress-kong`; `prod@ovh-mks` (user prod-deployer) defaults to `prod-2baf2cdd-9762-4a98-82e7-825cfcaf9bfa`; the current context is `prod@ovh-mks`.
- **Source:** `~/.kube/config`
- **How checked:** `kubectl config get-contexts` (names and namespaces only)
- **Checked:** 2026-12-01
- **Enforced by:** guard.js G2, G3 (`TARGETS` in policy.js)

### F7. Toolchain on this machine
- **Fact:** node 24.7.0, helm 4.3.2, kubectl 1.36.1, git 2.51.0 and Windows PowerShell 5.1 are installed; jq, make, bats, shellcheck and pwsh are not. `bash` on PATH is `C:\Windows\system32\bash.exe` (WSL); Git Bash is `C:\Program Files\Git\bin\bash.exe`.
- **Source:** this machine
- **How checked:** `--version` of each tool; `Get-Command` for the missing ones and for every `bash` on PATH
- **Checked:** 2026-12-01
- **Enforced by:** checks.js finds Git Bash next to git.exe (post-edit.test.js)

### F8. The Hindsight chart has no values schema
- **Fact:** `oci://ghcr.io/vectorize-io/charts/hindsight` 1.3.0 ships no `values.schema.json`, so a misspelled values key renders without error.
- **Source:** the chart package
- **How checked:** `helm pull` of 1.3.0, then `helm template` with a values file holding `apii:` returned exit 0
- **Checked:** 2026-12-01

### F9. DevPanel's deploy webhook log prints the access token
- **Fact:** the webhook (CD) log prints `DP_ACCESS_TOKEN` in plain text, and a username containing "@" goes into the git URL unencoded.
- **Source:** the agent's session notes of 2026-11-29 (HANDOFF.md, local only)
- **How checked:** seen in the webhook log during the Part 1 CD setup, as recorded in those notes; not re-checked since
- **Checked:** 2026-11-29

### F10. What the DevPanel CLI source says about upload and list
- **Fact:** `upload` requires all of `-w`, `-p`, `-a` and ignores the `devpanel config` defaults; the file lands in `$APP_ROOT` under its own name; the S3 copy is deleted after the import; an expired login is not refreshed ("Not logged in"); the whole file is read into memory. `list applications` prints only a table: ID and PROJECT ID 26 wide (24-character IDs fit), URL 42 wide (long host names are cut), default filter = deployed and running. The login lives in `~/.devpanel/credentials.json`.
- **Source:** github.com/devpanel/devpanel-node-cli at 6ee203f: src/index.ts:71-73, 131; src/commands/upload.ts:67-72, 102, 131-139; src/commands/list-applications.ts:25, 94-98; src/config/store.ts:6-7
- **How checked:** read the source in a local clone (D:\dp-fix\devpanel-node-cli); not run against DevPanel
- **Checked:** 2026-12-01

### F11. Git Bash curl takes the Authorization header from stdin
- **Fact:** `printf 'header = "Authorization: Bearer %s"\n' "$t" | curl -K - ...` sends the header; the token is never a process argument (printf is a bash builtin) or a file.
- **Source:** this machine, curl 8.15.0 (x86_64-w64-mingw32) in Git for Windows
- **How checked:** a localhost listener received `Authorization: Bearer <fake token>` and the JSON body
- **Checked:** 2026-12-01

### F12. devpanel upload lands in /var/www/html
- **Fact:** a file sent with `devpanel upload` arrives in the app's `$APP_ROOT`, which is `/var/www/html`, where the Command webhook runs and where `.devpanel/dp-import.sh` finds it.
- **Source:** the user's end-to-end run of this add-on on the demo app (first seen by the earlier attempt the same day)
- **How checked:** `ddev devpanel-push --replace` uploaded `dp-<job>-*` with `devpanel upload`; the importer started by the webhook found them in the app root and reported Import OK, 62 tables (backup .logs/backup-before-replace-20261201-172918.sql.gz); from outside, the dump answered 404
- **Checked:** 2026-12-01

### F13. One Command Access Token per DevPanel account
- **Fact:** the token for the console Command webhook is created under Account > Command Access Token; there is one per account, not per app. The add-on reads it from `~/.devpanel/cmd-token.txt` (or `DP_CMD_TOKEN_FILE`).
- **Source:** the user, who created it on 2026-12-01
- **How checked:** created in the console by the user
- **Checked:** 2026-12-01

### F14. The Command webhook answers with only a log pointer
- **Fact:** POST `/webhooks/applications/<appId>/command` answers at once with only `{"log_detail": "<URL ending in /cli-logs/<time>.log>"}`, the slashes sometimes JSON-escaped (`https:\/\/...`). The URL is a pointer, often empty or 404: it never carries the result, which comes from the importer's status file. Without a token, or with a wrong one, the webhook answers 401.
- **Source:** the user's first test of the webhook on 30 Nov; the 401 answers in the user's end-to-end run on 2026-12-01
- **How checked:** called by the user with the Command Access Token, then without a token and with a wrong one
- **Checked:** 2026-11-30
- **Enforced by:** part1-ddev-devpanel-push/tests/data.test.js (the stubs answer with that shape, escaped and plain; the add-on prints the pointer unescaped and reads the result from the status file)

## Footguns

- If guard.js blocks every tool call (for example node is missing), the user, not the agent, adds `"disableAllHooks": true` to `.claude/settings.local.json`, fixes the cause and removes the line.
- `core.hooksPath` is set per clone: `git config core.hooksPath .githooks`. check.ps1 fails until it is set.
- Commit the hook with `git add --chmod=+x .githooks/pre-commit`: on Windows a pathspec commit drops +x (AI-NOTES #6). pre-commit.test.js checks the mode once the file is tracked.
- Fake secrets in tests are assembled at runtime (`tools/tests/fakes.js`); no file holds a real-looking key.
- `.ps1` files stay ASCII (Windows PowerShell 5.1 reads BOM-less UTF-8 as ANSI). Text piped from Windows PowerShell 5.1 into node starts with a UTF-8 BOM; the hooks strip it.
- Git Bash rewrites arguments of native programs that look like path lists: `git show origin/main:.devpanel/x` becomes `origin\main;.devpanel\x`. Prefix that one command with `MSYS_NO_PATHCONV=1` (not globally: `/tmp/...` arguments need the conversion).
- Tests of the add-on run Git's `usr\bin\bash.exe`: `bin\bash.exe` puts /mingw64/bin, with the real curl, before the stubs.
