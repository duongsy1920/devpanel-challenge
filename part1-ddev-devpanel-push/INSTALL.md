# Part 1 - Installation guide: move a DDEV Drupal site to DevPanel

What you get: `ddev devpanel-push` ships the site's code through git, and `--data` / `--replace` send its
database and uploaded files through the DevPanel CLI. Data never goes into git.

Technical background: [README.md](README.md).

## 1. Before you start

| You need | Check |
|---|---|
| DDEV 1.24 or newer, with Docker running | `ddev version` |
| A Drupal 10/11 site in DDEV (any docroot, e.g. `web`) | `ddev describe` shows it running |
| Apache in DDEV, like DevPanel's PHP App | `ddev config --webserver-type=apache-fpm` |
| The site in git, pushed to a **private** repository (`origin`) | `git remote -v` |
| A DevPanel account, connected to the git host with a token that can read this repository | DevPanel console > Workspaces |
| The DevPanel CLI, logged in | `devpanel profile` |
| A Command Access Token (console: **Account > Command Access Token**, one per account) | saved, alone on one line, in `~/.devpanel/cmd-token.txt` |

Save the token without showing it on screen, for example by pasting it into a new file in an editor.
Keep it outside every repository.

A `.gitignore` that keeps Composer downloads, uploaded files and DDEV's local files out of git:

```
/vendor/
/recipes/
/web/core/
/web/modules/contrib/
/web/themes/contrib/
/web/profiles/contrib/
/web/libraries/
/web/sites/*/files/
/web/sites/*/settings.ddev.php
/web/sites/*/settings.local.php
/.ddev/.*
/.ddev/db_snapshots/
```

## 2. Install the add-on

From the site's folder:

```bash
ddev add-on get <path>/part1-ddev-devpanel-push
git add . && git commit -m "Add the devpanel-push add-on"
```

## 3. Push the code

```bash
ddev devpanel-push
```

It refuses to run with uncommitted changes. Then it adds the DevPanel scripts to `.devpanel/` and one
include line to `settings.php`, adds the `.gitignore` lines that keep data out, commits, pushes, and
prints the DevPanel settings to use.

## 4. Create the app on DevPanel

1. DevPanel console > your workspace > **Projects > Create From Scratch** > pick the repository.
2. Deploy the branch's application with the printed values: **PHP App (Apache)**, **From scratch**, the
   **PHP version** and the **web root** (`/var/www/html/web`).
3. Wait for the deploy (a few minutes). The app's database is still empty at this point.
4. Optional, for automatic code updates: the app's **Webhook CD** tab > copy the workflow to
   `.github/workflows/devpanel.yml`, add the repository secrets `DP_USERNAME` (your **git host
   username**, not your email) and `DP_ACCESS_TOKEN`, commit and push.

## 5. Tell the add-on which app this branch deploys to

```bash
ddev devpanel-push --setup
git add .ddev/devpanel-push.conf && git commit -m "DevPanel target" && git push
```

It asks for the workspace ID (from the console URL `/workspaces/<id>`), lists the workspace's apps, and
asks for the app ID (first column) and the app's URL (`https://...devpanel.app`). The list cuts long
host names, so copy the URL from the browser.

## 6. Load the data

```bash
ddev devpanel-push --data
```

Expected end of the output:

```
==> Waiting for the result
    start
    ...
    cache-rebuild
Import OK: 62 tables, 143 files (importer 1, mode load).
==> Deleting the status file on the app
    deleted
```

If this machine cannot resolve `*.devpanel.app`, run it as `DP_RESOLVE_IP=51.81.200.179 ddev devpanel-push --data`.

## 7. Day-to-day use

| You want | Command | What happens on DevPanel |
|---|---|---|
| Ship code and dependency changes | `ddev devpanel-push` | Composer install and cache rebuild; **the app's content is kept** |
| Fill a new, empty app | `ddev devpanel-push --data` | Database imported, files restored. Refused if the database is not empty. |
| Publish your local content on purpose | `ddev devpanel-push --replace` | You type the app's host name to confirm. The app backs up its database to `.logs/backup-before-replace-<time>.sql.gz`, then replaces database and files. |

## 8. Check it worked

- The command ends with `Import OK` and `deleted`, exit code 0.
- The site shows the expected content and images.
- On the app (Code Server), `.logs/dp-import-*.log` is the importer's full log.

## 9. Roll back

- Undo a `--replace` (or a failed one: the `Rollback:` line names the backups), in the app's Code Server
  terminal. A run writes `.logs/backup-before-replace-<T>.sql.gz` (database) and, when the files folder was
  not empty, `.logs/files-before-replace-<T>.tgz` (files), with the same time stamp `<T>`. Only complete,
  checked backups get these names. Like the importer, the database part uses a private option file: the
  image's MariaDB client rejects the database's self-signed certificate otherwise (AI-NOTES #9).
  ```
  cd /var/www/html
  ls -1t .logs/backup-before-replace-*.sql.gz .logs/files-before-replace-*.tgz
  T=20261201-172918          # the time stamp the add-on printed
  # Database
  C="$(mktemp)"
  printf '[client]\nhost=%s\nport=%s\nuser=%s\npassword="%s"\n[client-mariadb]\ndisable-ssl-verify-server-cert\n' \
    "$DB_HOST" "${DB_PORT:-3306}" "$DB_USER" "$DB_PASSWORD" > "$C"
  { echo 'SET FOREIGN_KEY_CHECKS=0;'; mysql --defaults-file="$C" "$DB_NAME" -N -e 'SHOW TABLES' | sed 's/.*/DROP TABLE `&`;/'; } \
    | mysql --defaults-file="$C" "$DB_NAME"
  gunzip -c ".logs/backup-before-replace-$T.sql.gz" | mysql --defaults-file="$C" "$DB_NAME"
  rm -f "$C"
  # Files, if .logs/files-before-replace-$T.tgz exists: the folder gets exactly the backed-up files
  S="$(sudo -n true 2>/dev/null && echo 'sudo -n')"; F=web/sites/default/files   # <docroot>/sites/default/files
  $S find "$F" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
  $S tar -xzf ".logs/files-before-replace-$T.tgz" -C "$F"
  $S chown -R www-data:www-data "$F"
  vendor/bin/drush cache:rebuild
  ```
- Undo a code change: `git revert <commit> && git push` (the webhook redeploys).
- Remove the add-on: `ddev add-on remove devpanel-push`. Then delete `.devpanel/`, `.ddev/devpanel-push.conf`,
  and the DevPanel include lines at the end of `settings.php` if you no longer deploy to DevPanel.

## 10. Repositories made with the earlier version

The earlier version committed `.devpanel/dumps/db.sql.tgz` and `files.tgz`. The first plain
`ddev devpanel-push` of this version stops tracking them (they stay on your disk) and pushes. Until then,
`--data` and `--replace` refuse to run. The old dumps remain in the repository's history; the command
prints how to remove them (`git filter-repo`, then a force push), which you decide for each repository.

## 11. Common problems

| Symptom | Cause and fix |
|---|---|
| `Error: uncommitted changes` | Commit your work first |
| `no complete DevPanel target ...` | Run `ddev devpanel-push --setup` |
| `this repository still tracks .devpanel/dumps` | Run a plain `ddev devpanel-push` first |
| `... does not have importer 1` | Run a plain `ddev devpanel-push` and wait for the deploy |
| `app ... is not running` | Start (unpause) the app in the console; `devpanel upload` needs a running app |
| `Not logged in` | `devpanel login` (the CLI does not refresh an expired login) |
| `no Command Access Token in ...` | Create it under Account > Command Access Token and save it in `~/.devpanel/cmd-token.txt` |
| `the database is not empty` | The app already has data: use `--replace`, which backs it up first |
| `the import did not start within 300s` | Open the printed webhook log URL; check that the app has `.devpanel/dp-import.sh` (pushed and deployed) |
| `the console refused the Command webhook call` | Nothing was imported. A 401 means the token in `~/.devpanel/cmd-token.txt` is wrong or missing |
| `No answer from the console` | The import may have started anyway; the command reads its status file and reports the result |
| `The result is unknown` | Read `.logs/dp-import-*.log` on the app (Code Server) before running the command again: the import may still be running |
| `Cannot read https://... (HTTP 000)` | This machine cannot resolve the app host: set `DP_RESOLVE_IP` |
| `the importer stopped responding at step ...` | Read `.logs/dp-import-*.log` on the app |
| Webhook fails at once; the Webhook CD log shows `URL rejected: Port number was not a decimal number` | `DP_USERNAME` contains an email: set it to the git host username |
