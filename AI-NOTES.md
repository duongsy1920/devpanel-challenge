# Working with AI on this repo

Tool: Claude Code, an agent in the terminal. The AI writes the code; I give it the problem and the
verified facts, correct its plan, read every diff and run the real tests. When it gets something
wrong, I fix the harness so the mistake cannot come back, not only the code.

## 1. The loop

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
    b2 -->|"approved"| b3["Test first: red<br/>then code: green"] --> b4["/verify"]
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
  D -.->|"back to /verify"| B
```

Examples from Part 1:
- The review said data never goes into git (row 19). I tested the CLI before prompting: `devpanel exec`
  answered 404, `devpanel upload` worked. The plan was built on those facts (F1, F3).
- My live run printed "no URL returned": the AI had guessed the webhook's answer (row 23). Now a test
  replays the real answer and INVARIANTS F14 records it.
- A deliberate refusal showed as a red Error in DevPanel (row 24). Now it exits 0 with state=refused,
  and a test checks both exit codes.

## 2. The harness: what the AI works inside

```mermaid
flowchart LR
  subgraph K["What the AI reads"]
    direction TB
    k1["CLAUDE.md<br/>parts, environment, footguns"] -->|imports| k2["INVARIANTS.md<br/>rules: what enforces each<br/>facts: source + date"]
  end
  subgraph G["Every tool call"]
    direction TB
    g1["guard.js, before<br/>blocks secrets, dumps,<br/>wrong namespace"] --> g2["settings.json<br/>deny and ask lists"] --> g3["post-edit.js, after<br/>bash -n, helm lint"]
  end
  subgraph V["Before saying done"]
    direction TB
    v1["/verify<br/>tools/check.ps1"] --> v2["all tests<br/>+ repo checks"]
  end
  subgraph O["Outside the AI"]
    direction TB
    o1["git pre-commit<br/>dumps, secrets"] ~~~ o2["Cluster RBAC<br/>2 contexts, 2 namespaces"]
  end
  K --> G --> V --> O
```

Cluster changes, force pushes, uploads and any edit to the harness itself stop and ask me, so the AI
cannot loosen its own rules. The hooks read command text, so a variable or a generated script can slip past them. That is why the
real boundaries sit outside the AI: the git pre-commit hook and the cluster's own permissions.
Every check has a test that makes it fail first; `/verify` runs them all.

## 3. Where the AI was wrong, and how it was caught

<details>
<summary>The full log (25 rows; other files refer to these row numbers)</summary>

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
| 19 | 1 | Designed Part 1 around committing the database and files to the site's repository (`.devpanel/dumps`, DevPanel's "Import from Repository", rows 2-3) | The 30 Nov review: data never goes into git; git carries code, data reaches the app through the DevPanel CLI | `--data` / `--replace` send it with `devpanel upload` and start an importer from the repo through the console Command webhook; the plain push ships code only; INVARIANTS I14 and F4, proven by the add-on's tests |
| 20 | 1 | The importer's heartbeat and its steps could share one temp file when writing the status | An intermittent test failure, "step import-database failed": one `mv` found the temp file already moved by the other writer | One temp file per writer; a test with a 50 ms heartbeat fails on the old code and passes on the fix |
| 21 | 1 | `git show origin/<branch>:<path>` behaves the same in Git Bash | data.test.js: right after pushing the importer, the add-on said it was missing; Git Bash had rewritten the argument to `origin\main;.devpanel\...` for git.exe | `MSYS_NO_PATHCONV=1` on that one command; footgun in CLAUDE.md and INVARIANTS |
| 22 | harness | Hook input on stdin is plain JSON | Piping a test payload from Windows PowerShell 5.1 added a UTF-8 BOM, and both hooks failed to parse it | The hooks strip a leading BOM; tests send BOM-prefixed input |
| 23 | 1 | Guessed the Command webhook's answer (a stub returning `{"logUrl": "https://..."}`) and parsed the first plain `https://` URL | The user's end-to-end run printed "no URL returned" every time: the webhook answers only `{"log_detail": ...}`, slashes JSON-escaped (`https:\/\/`) | The parser reads `log_detail` and unescapes it; the stubs answer with the real shape, escaped and plain (INVARIANTS F14). Lesson: a stub copies a verified response, never a guessed one |
| 24 | 1 | Made the importer exit non-zero when it refuses to load into a non-empty database | The user's end-to-end run: the deliberate refusal showed as a red Error in the app's Activities | A refusal on purpose writes state=refused and exits 0; the command still exits 1 with the same message; tests check both exit codes |
| 25 | 1 | Wrote the database backup straight to its final name, let a failure's status drop the backup name, overlaid the files archive without a files backup, and called sudo without checking it works | An independent review comparing with an earlier implementation; confirmed by the user in dp-import.bash | Backups go to `.part`, are checked, then renamed (stale `.part` removed); the failed status keeps `backup=`/`files_backup=` and the command prints `Rollback:` with INSTALL section 9; the files folder is backed up and its contents swapped; `sudo -n true` probe; tests for each, red first |


**Part 3: found by reading the chart, not by a failure.** Before installing, the chart's templates showed that its bundled PostgreSQL writes the password in plain text into the StatefulSet and the database URL. The values file turns it off and declares the same pgvector database through `extraObjects`, with the password from the Secret.

**Part 1: two versions.** Rows 1–9 were found while building a first, longer version of the add-on
(still in this repo's history). The submitted folder is the shorter version used in the demo video,
published as `duongsy1920/ddev-devpanel-push` v0.1.0. Every fix above is in it: Mutagen sync,
`.devpanel/dumps/*.tgz`, the Drupal `.devpanel` kit with Composer, the private MySQL option file with
`disable-ssl-verify-server-cert`, the backup before `--replace-remote`, the hash salt and trusted host,
and the printed PHP version and web root. What it leaves out are the first version's extra options
(`--dry-run`, `--no-push`, `--skip-db`, `--skip-files`, `--allow-dirty`, `--no-kit`, `--branch`,
`--max-mb`, `--old-host`, `--files-dir`) and its dump size check, to keep the demoed command simple.

</details>
