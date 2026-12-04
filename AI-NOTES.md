# Working with AI on this repo

The AI writes the code. I give it verified facts and limits, check its work, and when it is wrong
I change the harness so it cannot be wrong the same way again.

## How I work with it

```mermaid
flowchart LR
  subgraph A["1. Before any code: me"]
    direction TB
    a1["Requirement"] --> a2["Explain it back"] --> a3["Verify the platform<br/>with small live tests"] --> a4["Prompt: facts, limits<br/>plan only"]
  end
  subgraph B["2. AI builds, I steer"]
    direction TB
    b1["AI proposes a plan"] --> b2{"I review it"}
    b2 -->|"wrong: correct it"| b1
    b2 -->|"approved"| b3["Test first: red<br/>then code: green"] --> b4["Run every test<br/>/verify"]
  end
  subgraph C["3. Proof: me"]
    direction TB
    c1["Read every diff<br/>no hand edits"] --> c2["Real run on DevPanel<br/>+ test from outside"] --> c3["Commit, PR"]
  end
  subgraph D["4. A real failure: teach it back"]
    direction TB
    d1["AI turns it into<br/>a failing test"] --> d2["Fix until green"] --> d3["Rule or fact in INVARIANTS<br/>+ the check that enforces it"]
  end
  A --> B --> C
  C -.->|"fails"| D
  D -.->|"back to the tests"| B
```

## When it is wrong

```mermaid
flowchart LR
  subgraph W["It was wrong"]
    w1["Put the database in git<br/>caught at the 30 Nov review"]
    w2["First plan ran the import<br/>with devpanel exec<br/>caught: I tested it, 404"]
    w3["Guessed what the webhook returns<br/>caught in my live run"]
  end
  subgraph T["I taught it: a line in INVARIANTS.md"]
    t1["Rule: data never goes<br/>into git"]
    t2["Fact: devpanel exec<br/>does not exist yet"]
    t3["Fact: the webhook returns<br/>only a link to a log"]
  end
  subgraph N["Now it is stopped"]
    n1["Blocked before it runs:<br/>git add of a dump<br/>also the git hook and a test"]
    n2["Blocked before it runs:<br/>devpanel exec"]
    n3["A test sends the real answer;<br/>a wrong guess fails it"]
  end
  w1 --> t1 --> n1
  w2 --> t2 --> n2
  w3 --> t3 --> n3
```

## What it works inside

```mermaid
flowchart LR
  subgraph K["What the AI reads"]
    direction TB
    k1["CLAUDE.md<br/>the project, the environment,<br/>known traps"] -->|imports| k2["INVARIANTS.md<br/>the rules, and what enforces each;<br/>platform facts, with source and date"]
  end
  subgraph G["Every tool call"]
    direction TB
    g1["guard.js, before it runs<br/>blocks secrets, dumps,<br/>the wrong cluster namespace"] --> g2["settings.json<br/>what it may never run,<br/>what needs my OK"] --> g3["post-edit.js, after an edit<br/>checks the script or chart<br/>it just changed"]
  end
  subgraph V["Before saying done"]
    direction TB
    v1["/verify<br/>one command: tools/check.ps1"] --> v2["every test<br/>and every repo check"]
  end
  subgraph O["Outside the AI"]
    direction TB
    o1["git pre-commit hook<br/>no dump, no secret<br/>gets committed"] ~~~ o2["Cluster permissions<br/>only our two namespaces"]
  end
  K --> G --> V --> O
```

## Every mistake so far

<details>
<summary>The full log (34 rows; other files refer to these row numbers)</summary>

| # | Part | What the AI assumed | How it was caught | Fix |
|---|---|---|---|---|
| 1 | 1 | The first version built `files.tgz` with `ddev exec tar` and then immediately size-checked and `git add`-ed it on the host, assuming a file written in the container is instantly visible on the host. | Manual run on Windows: the size check listed only `db.sql.tgz`, and `git status` showed `files.tgz` untracked after the push. | On macOS/Windows DDEV syncs the project with Mutagen, asynchronously. Added `ddev mutagen sync` after each cross-boundary write (host → container before `tar`, container → host before the size check and commit), and a hard failure if an expected archive is missing. |
| 2 | 1 | Early research produced the database dump as `db.sql.gz` (what `ddev export-db` emits). | Reading DevPanel's "Importing Apps" docs: the import expects `/.devpanel/dump/db.sql.tgz`, a tar archive containing `db.sql`. | Export plain SQL, then `tar -czf db.sql.tgz db.sql` inside the container. |
| 3 | 1 | The command followed the docs and wrote the archives to `/.devpanel/dump/`. | Opening the app's Deploy screen in the console: "Import from Repository (Use files in .devpanel folder)" fixes the paths to `.devpanel/dumps/db.sql.tgz` and `.devpanel/dumps/files.tgz` (plural). The docs are out of date. | `DUMP_DIR=.devpanel/dumps`; the README notes the docs/console mismatch. Lesson: verify against the product, not only the docs. |
| 4 | 1 | Assumed DevPanel itself imports `.devpanel/dumps/*` and builds the app, so pushing the two archives was enough. | First real deploy (PHP App / Apache, PHP 8.3): every URL returned a PHP fatal error, `vendor/autoload_runtime.php` missing. Reading DevPanel's public templates (`devpanel-demo/wordpress`, `devpanel/starshot`) showed the repo's own `.devpanel/` scripts do the work: `re-config.sh`/`init.sh` run `composer install`, extract `files.tgz`, import `db.sql.tgz` only when the database is empty, and `settings.devpanel.php` reads `DB_*`/`DP_HOSTNAME` from the environment. | The add-on must also install a Drupal `.devpanel/` kit (written for this project, not copied) when the repo has none. |
| 5 | 1 | The kit's `re-config.sh` passed the DB password through `MYSQL_PWD` (to keep it out of `ps`), and treated a failed `SHOW TABLES` (stderr hidden) as "database empty". | Simulating a DevPanel deploy in the DDEV web container (fresh clone, empty DB, DevPanel env vars): "Access denied"; the container's `~/.my.cnf` overrides `MYSQL_PWD`. | Write a private temp option file and call `mysql --defaults-file=…` (reads only that file); let a connection error stop the script. Simulation then passed: 62 tables, node and image restored, a second run keeps server-side edits. |
| 7 | 1 | Assumed the kit's `composer install` would finish quickly on DevPanel, and first concluded "DevPanel does not run init.sh" from a site still missing `vendor/`. | Deploy log of a fresh branch app: `run /var/www/html/.devpanel/init.sh` (DevPanel does run it, output in `.logs/init.sh.log`). That log stopped at "== Composer dependencies"; 22 minutes later the container was `OOMKilled` (limits 250m CPU / 1Gi, shared with Apache and Code Server) and init.sh is not re-run after a restart. | Open: make the build fit Micro-2 or document a minimum size, make init.sh resumable, log Composer's output. Lesson: read the platform's own logs before concluding. |
| 8 | 1 | Picked PHP 8.3 on DevPanel "to match the test site" without checking, then blamed the 0.25-CPU app size when the build "took 20 minutes" (and drafted a "minimum size" README note). | Once Composer's stderr reached the kit's own log: it failed in the first second, `symfony/cache v8.0.15 requires php >=8.4`. The DDEV project runs PHP 8.4 (`.ddev/config.yaml`), so its lock file cannot install on 8.3. Nothing was slow; it never started. | `ddev devpanel-push` now prints the DevPanel settings to choose, taken from DDEV (`DDEV_PHP_VERSION`, docroot). Lessons: check the environment facts instead of assuming; get the real error before theorising about performance. |
| 9 | 1 | The local simulation (DDEV database, no TLS) was taken as proof that the kit's `mysql` calls work on DevPanel. | Kit log on DevPanel after the PHP fix: Composer done in 57 s on Micro-2, then `ERROR 2026 (HY000): TLS/SSL error: self-signed certificate in certificate chain` at `SHOW TABLES`. The image's MariaDB client verifies the server certificate by default; the cluster DB's certificate is self-signed. | `disable-ssl-verify-server-cert` under `[client-mariadb]` in the private option file (still encrypted). Fresh deploy then worked end to end in about 2 minutes: home page, article, and the image byte-for-byte. Lesson: a simulation only proves what it reproduces; list its differences from the target. |
| 6 | 1 | Committed the kit with `git commit -- <paths>` after `git update-index --chmod=+x`. | Second run refused to start: "uncommitted changes". On Windows (`core.filemode=false`) a pathspec commit re-reads files from disk and stores `100644`; the `+x` stayed only in the index. | Commit only what is staged (the tree is checked clean first). `git ls-tree HEAD` now shows `100755`. |
| 10 | 2 | The Kong account (`lb-operator`) was read-only | `kubectl auth can-i --list` showed it could manage Services | Checked every permission with `auth can-i` before asking DevPanel for access |
| 11 | 2 | `auth can-i scale deployments` is a valid check | kubectl rejected the verb: scaling is `update`/`patch` on `deployments/scale` | Used `auth can-i update deployments/scale` |
| 12 | 2 | Deleting the site's pod would show the 503 | A curl loop every 2–3 s only saw 200: the old pod serves while Terminating | Reproduce with `scale --replicas=0` (test script too) |
| 13 | 2 | The page could promise the visitor "…refreshes itself in 30 seconds" | I questioned the promise; the site needs about 24 s to start but can take longer | Text says "wait a few minutes… will refresh automatically"; the meta refresh stays at 30 s |
| 14 | 2 | Rollback with `rollout undo --to-revision=<n>` for a fixed n | Revisions are renumbered on every patch/undo; the saved number disappeared | `gateway-unpatch.yaml` removes exactly what the patch adds |
| 15 | 3 | The first values file assumed an Ingress with TLS also stops plain HTTP | The test script's redirect check failed: `http://` still served the app (its 307 was the app's own redirect to `/dashboard`) | Kong annotations `konghq.com/protocols: https` and `konghq.com/https-redirect-status-code: "301"`; the test checks it every run |
| 16 | 3 | `kubectl run -i` would return the probe pod's output in the NetworkPolicy check | Under Windows PowerShell the attached output came back empty, so the check failed with `got ''` | Run the pod, wait for it to finish, read `kubectl logs`, delete it |
| 17 | 3 | Arguments pass through a PowerShell function unchanged | A bare `--` is swallowed by PowerShell, so kubectl read `-h` as help and never created the pod | Quote it: `'--'` |
| 18 | 3 | Recording tool: killing ffmpeg is a fine way to stop it | The Part 3 clip lost its last ~20 s (still in ffmpeg's buffers) | Stop with Ctrl+C sent to ffmpeg's console; re-recorded the ending |
| 19 | 1 | Designed Part 1 around committing the database and files to the site's repository (`.devpanel/dumps`, DevPanel's "Import from Repository", rows 2-3) | The 30 Nov review: data never goes into git; git carries code, data reaches the app through the DevPanel CLI | `--data` / `--replace` send it with `devpanel upload` and start an importer from the repo through the console Command webhook; the plain push ships code only; INVARIANTS I26 and F4, proven by the add-on's tests |
| 20 | 1 | The importer's heartbeat and its steps could share one temp file when writing the status | An intermittent test failure, "step import-database failed": one `mv` found the temp file already moved by the other writer | One temp file per writer; a test with a 50 ms heartbeat fails on the old code and passes on the fix |
| 21 | 1 | `git show origin/<branch>:<path>` behaves the same in Git Bash | data.test.js: right after pushing the importer, the add-on said it was missing; Git Bash had rewritten the argument to `origin\main;.devpanel\...` for git.exe | `MSYS_NO_PATHCONV=1` on that one command; footgun in CLAUDE.md and INVARIANTS |
| 22 | harness | Hook input on stdin is plain JSON | Piping a test payload from Windows PowerShell 5.1 added a UTF-8 BOM, and both hooks failed to parse it | The hooks strip a leading BOM; tests send BOM-prefixed input |
| 23 | 1 | Guessed the Command webhook's answer (a stub returning `{"logUrl": "https://..."}`) and parsed the first plain `https://` URL | The user's end-to-end run printed "no URL returned" every time: the webhook answers only `{"log_detail": ...}`, slashes JSON-escaped (`https:\/\/`) | The parser reads `log_detail` and unescapes it; the stubs answer with the real shape, escaped and plain (INVARIANTS F14). Lesson: a stub copies a verified response, never a guessed one |
| 24 | 1 | Made the importer exit non-zero when it refuses to load into a non-empty database | The user's end-to-end run: the deliberate refusal showed as a red Error in the app's Activities | A refusal on purpose writes state=refused and exits 0; the command still exits 1 with the same message; tests check both exit codes |
| 25 | 1 | Wrote the database backup straight to its final name, let a failure's status drop the backup name, overlaid the files archive without a files backup, and called sudo without checking it works | An independent review comparing with an earlier implementation; confirmed by the user in dp-import.bash | Backups go to `.part`, are checked, then renamed (stale `.part` removed); the failed status keeps `backup=`/`files_backup=` and the command prints `Rollback:` with INSTALL section 9; the files folder is backed up and its contents swapped; `sudo -n true` probe; tests for each, red first |
| 26 | 1 | Counted the importer lock's age from when it was taken, and read every failed webhook call as "nothing was imported" | Checking a review of the two webhook calls (3 Dec): an import past two hours could get a second run beside it; a call that timed out after the console took it was reported as not imported, and the cleanup call sent after a timeout could start that import itself | The heartbeat touches the lock; only a 4xx answer means nothing was imported, no answer means read the status file; the cleanup call only after a final state; tests red first |
| 27 | 1 | Its fix for #26 touched the lock from the heartbeat, without asking what happens when the importer dies first | Writing a test for the review's next question (are ok, error, refused really final): after `kill -9` of the importer, its orphaned heartbeat kept the lock fresh, which would block every later import for good | The heartbeat exits when its importer is gone (`kill -0 $$`) and never creates the lock (`touch -c`); the kill -9 test fails on the first fix and passes now |
| 28 | 1 | Wrote the way back from a `--replace` as a 14-line runbook in INSTALL.md (option file, DROP pipeline, tar, chown) and recorded the demo typing it | The owner, watching the recording (3 Dec): no developer would type that | `.devpanel/dp-restore.sh`: one command with the time stamp the add-on now prints after every `--replace` and in the `Rollback:` line; restore.test.js written first; importer 2, so the app always has it |
| 29 | 1 | The test stub recorded a call's arguments before its stdin, and the restore heartbeat test lists the calls while the restore runs | A full run of the Part 1 tests (3 Dec): that test failed once with ENOENT on `0001-sudo.stdin`, 83 of 84 passed: it read a call the stub was still recording | The stub writes `.stdin` first and renames `.args` into place last, so a listed call is always complete; a check that lists a call while its stdin is still being written failed on the old stub and passes now |
| 30 | 3 | The first delivery (official chart + `values-ovh.yaml`) assumed a pod's environment holds only what the chart sets. | While writing our own chart: the upstream chart sets `HINDSIGHT_API_PORT` explicitly "to override K8s service discovery". Kubernetes injects `<SERVICE>_*` variables for every Service in the namespace, and Hindsight reads `HINDSIGHT_API_*` as configuration. The user confirmed it on the live `hindsight-api` pod (variable names only): `HINDSIGHT_API_PORT`, `HINDSIGHT_API_SERVICE_HOST`, `HINDSIGHT_API_PORT_8888_TCP_*` come from the old Service. | Every pod of our chart sets `enableServiceLinks: false`. Harness: INVARIANTS I19, render check R5 with the fixture `bad-r5-service-links.yaml` (the upstream render fails it too). |
| 31 | 3 | "The API downloads its models on the first start", copied from the upstream chart's comment into the README, the values comments, NOTES.txt and rule I14, and repeated by the AI as the reason for the long startup probe. | The install was ready in 47 s. Looking in the pod: the model files (1.8 GB) carry the image's build date; only about 620 KB of metadata is fetched at start. | Text corrected everywhere; I14 rewritten with the evidence; I24 added (a platform fact says how it was checked). |
| 32 | 3 | Plan and first review treated "no authentication" as a documented limit of the first delivery and carried it into the new chart; nobody called the public URL without credentials. | Review of the running release: `GET /v1/default/banks` from outside answered 200 with no key, on both hosts. | Authentication in the chart (Hindsight's `ApiKeyTenantExtension` and the UI access key, both found in the image's source), on by default; 401 checks in `helm test` and test-hindsight.ps1; I20. |
| 33 | 3 | A second AI review reported "the PostgreSQL container runs as root" from `kubectl exec ... id`. | Listing the processes: every postgres process was uid 999; `exec` only shows the image's default user. The finding was overstated, the hardening gap was real (root-capable container, capabilities not dropped). | Stated precisely; `runAsUser: 999`, no capabilities, seccomp, tested on a fresh volume before applying it to the running release; I21. |
| 34 | 3 | The render check (`checks.js --render`) read every file as UTF-8. Windows PowerShell 5.1, the VS Code terminal here, saves `helm template ... > x.yaml` as UTF-16LE, so a render that breaks the rules matched none of them and passed. | Preparing the Part 3 demo: the first delivery's render passed in the VS Code terminal but failed when saved as UTF-8. | The check decodes the file by its byte-order mark; a test saves a failing fixture as UTF-16LE and expects it to fail (`tools/tests/chart.test.js`). |


**Part 3: found by reading the chart, not by a failure.** Before installing, the chart's templates showed that its bundled PostgreSQL writes the password in plain text into the StatefulSet and the database URL. The first delivery turned it off and declared the same pgvector database through `extraObjects`, with the password from the Secret. Writing our own chart (`part3-hindsight-ovh/chart/hindsight`) then showed two more problems the values file could not fix: the upstream chart loads the whole Secret with `envFrom` into the API and the control plane (the UI pod gets the LLM key and the database password), and service links (#30). The render check (INVARIANTS I16, I19) now fails all of them, on the upstream render as well.

**Part 1: three versions.** Rows 1–9 were found while building a first, longer version of the add-on
(still in this repo's history). The shorter version, used in the first demo video, committed the
database and files to git. After the 30 Nov review the submitted folder was rebuilt so that git
carries code only (row 19): `--data` and `--replace` send the dumps with `devpanel upload`, and one
Command webhook call runs the importer on the app.
What rows 1–9 fixed is still in it: Mutagen sync, the Drupal `.devpanel` kit with Composer, the private
MySQL option file with `disable-ssl-verify-server-cert` (now in the importer and `dp-restore.sh`), the
hash salt and trusted host, and the printed PHP version and web root. The `.devpanel/dumps` path of
rows 2–3 is gone: the add-on stops tracking it in a repository an older version pushed. The backup
before `--replace-remote` became the importer's backup of the database and the files before a
`--replace`, undone with one command (rows 25 and 28). The first version's extra options (`--dry-run`,
`--no-push`, `--skip-db`, `--skip-files`, `--allow-dirty`, `--no-kit`, `--branch`, `--max-mb`,
`--old-host`, `--files-dir`) are still left out, to keep the command simple.

</details>
