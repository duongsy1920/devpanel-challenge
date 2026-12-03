# ddev-devpanel-push

A [DDEV](https://ddev.com) add-on that ships a local Drupal site to [DevPanel](https://www.devpanel.com):
**code through git, data through the DevPanel CLI**. The database and files never go into git.

```
ddev devpanel-push             # code: .devpanel/ scripts and settings, commit, git push
ddev devpanel-push --setup     # once per branch: which DevPanel app this branch deploys to
ddev devpanel-push --data      # load this site's database and files into the app's EMPTY database
ddev devpanel-push --replace   # back up the app's database, then replace its database and files
```

Step-by-step guide: [INSTALL.md](INSTALL.md). The `v0.1.0` tag of
[duongsy1920/ddev-devpanel-push](https://github.com/duongsy1920/ddev-devpanel-push) is the earlier
version, which committed the data to git; this folder replaces it.

## How it works

```mermaid
flowchart LR
  subgraph M["My machine (DDEV)"]
    direction TB
    m1["ddev devpanel-push<br/>code only"]
    m2["ddev devpanel-push<br/>--data or --replace<br/>exports the database and files"]
  end
  subgraph D["DevPanel app"]
    direction TB
    d1["Webhook CD<br/>deploys the code"]
    d2["The dumps land in /var/www/html,<br/>outside the web root"]
    d3["dp-import.sh<br/>backs up, imports,<br/>deletes the dumps"]
  end
  m1 -->|"git push: code, never data"| d1
  m2 -->|"1. devpanel upload"| d2
  m2 -->|"2. Command webhook<br/>with my Command Access Token"| d3
  d2 -.-> d3
```

| Where | What |
|---|---|
| Your machine, plain push | Adds or refreshes the DevPanel scripts in `.devpanel/`, includes `settings.devpanel.php` from `settings.php`, keeps data out of git (`.gitignore`), commits, pushes. An old repository that still tracks `.devpanel/dumps` stops tracking it. |
| DevPanel, every deploy and push (`.devpanel/init.sh`, `re-config.sh`, Webhook CD) | `composer install --no-dev`, hash salt, files folder, `drush cache:rebuild`. **No data import.** |
| Your machine, `--data` / `--replace` | Exports the database (`ddev export-db`) and the public files (without `styles/ css/ js/ php/`), sends them with `devpanel upload` together with a small job file (checksums, mode), then starts the importer through the console **Command webhook**. |
| DevPanel, `.devpanel/dp-import.sh` | Started by the webhook as `sh /var/www/html/.devpanel/dp-import.sh`. Checks the checksums; `--data` refuses a database that is not empty; `--replace` first backs up the database to `.logs/backup-before-replace-<time>.sql.gz` (the 3 newest are kept) and only then drops the tables; imports, restores the files, `drush cache:rebuild`. |
| Drupal on DevPanel (`.devpanel/settings.devpanel.php`) | Database credentials and host name from DevPanel's environment variables; loaded only when `DP_HOSTNAME` is set, so DDEV keeps `settings.ddev.php`. |

### How the result comes back, and what is public

- The Command webhook runs one simple command, asynchronously, and answers at once with only
  `{"log_detail": "<URL ending in /cli-logs/<time>.log>"}`: a pointer, often empty or 404, never the result.
  **That log is public**, so the importer prints nothing to it. It writes its details to
  `.logs/dp-import-<time>.log` on the app (outside the web root, readable in Code Server).
- A refusal on purpose (`--data` into a database that is not empty) is not a failure of the importer:
  it writes `state=refused` and exits 0, so the app's Activities show no error. The command still
  stops with the message and exit code 1.
- Progress and result go to `https://<app>/dp-import-status/<job>.txt`. The job id is 128 random bits,
  and the file holds only the state, step, counts and backup file name. The add-on polls it every 3 s,
  prints the result, then calls the webhook again: a run without a job deletes the status files. The
  add-on waits until the URL answers 404. That second call goes out only after a final state (ok,
  error, refused) was read: it runs the same importer, so sent earlier it could start a waiting import
  itself. Without a final state, or if the machine is off or the run is interrupted, every importer
  run deletes status files and stray uploads older than one hour.
- A webhook call without an answer (timeout, dropped connection, 5xx) may still have reached the app,
  so the add-on reads the status file anyway; only a 4xx answer means nothing was imported. Importer
  runs never overlap: a lock in `.logs/`, touched by the heartbeat, so only a lock untouched for two
  hours counts as left behind by a killed run. The heartbeat stops as soon as its importer is gone.
- Uploads land in the app root, `/var/www/html`, outside the web root `/var/www/html/web`, under the same
  random names. The importer moves them to a private folder at once and deletes them at the end.
- The Command Access Token is read from `~/.devpanel/cmd-token.txt` and handed to curl as a config on
  stdin. It is never a command-line argument, never in a file in the project, and never printed. It is
  sent only to `console.devpanel.com`.

## Requirements

- DDEV 1.24 or newer, a Drupal project (`ddev config --project-type=drupal11`, any docroot), Apache
  locally for parity: `ddev config --webserver-type=apache-fpm`.
- A git repository with an `origin` that DevPanel deploys from.
- The DevPanel CLI ([`@devpanel/cli`](https://github.com/devpanel/devpanel-node-cli)) on PATH, logged in (`devpanel login`).
- A Command Access Token (console: Account > Command Access Token; one per account) saved in
  `~/.devpanel/cmd-token.txt`, on one line.
- The app deployed **and running**: `devpanel upload` needs a running app.

## Configuration

`--setup` writes `.ddev/devpanel-push.conf` (commit it; IDs are not secrets):

```
workspace=<24 hex>
project=<24 hex>
app.<branch>=<24 hex>
url.<branch>=https://<app host>
```

Environment variables override it: `DEVPANEL_WORKSPACE`, `DEVPANEL_PROJECT`, `DEVPANEL_APP`,
`DP_APP_URL`. Others:

| Variable | Default | Use |
|---|---|---|
| `DP_CMD_TOKEN_FILE` | `~/.devpanel/cmd-token.txt` | Where the Command Access Token is (outside the repository) |
| `DP_RESOLVE_IP` | (unset) | For machines that cannot resolve `*.devpanel.app`: curl reaches the app host at this address (`--resolve`), e.g. the ingress `51.81.200.179`. Used only for the app, never for the console. |
| `DP_IMPORT_TIMEOUT` | 1800 | Seconds before giving up waiting for the result |
| `DP_IMPORT_STALL` | 180 | Seconds without a heartbeat from the importer before reporting a stall |
| `DP_START_TIMEOUT` | 300 | Seconds for the importer to start after the webhook call |

## Rollback

- A `--replace`, or a failed one: the importer first writes `.logs/backup-before-replace-<T>.sql.gz` and,
  when the files folder is not empty, `.logs/files-before-replace-<T>.tgz`. Each is written to `.part`,
  checked, then renamed, and 3 of each are kept. The add-on prints their names and the command that puts
  them back, also on failure (`Rollback:`). In the app's Code Server terminal:

  ```
  sh /var/www/html/.devpanel/dp-restore.sh 20261203-084538
  ```

  It checks both backups before changing anything, takes the importer's lock (never beside an import),
  drops every table, loads the database backup, swaps the files folder's contents, and rebuilds the cache.
  Without a time stamp it lists the restore points and changes nothing.
- Code: `git revert <commit> && git push` (Webhook CD redeploys).
- Old repositories: the plain push stops tracking `.devpanel/dumps`, but the old dumps stay in history.
  To remove them: `git filter-repo --path .devpanel/dumps --invert-paths`, force-push, everyone
  re-clones. The add-on leaves that to you because it rewrites shared history.

## Tests

`node --test "tests/*.test.js"` (Node 18+; on Windows, Git for Windows). The tests run the command and
the importer with stubs for `ddev`, `devpanel`, `curl`, `mysql`, `mysqldump`, `sudo`, `composer` and
`drush`. They refuse to start if any of those would resolve to the real program, and they never reach
DevPanel or the network.

## Limits

- Drupal only. The app's files folder ends up holding exactly the files sent (files that exist only on
  the app are removed, after the files backup).
- `devpanel upload` reads each file into memory before sending it.
- The app's web root must be `/var/www/html/<docroot>`, as printed by the plain push: the status file
  is served from there.
