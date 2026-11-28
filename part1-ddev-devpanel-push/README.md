# ddev-devpanel-push

A [DDEV](https://ddev.com) add-on that packages a local Drupal site (database + public files) and
pushes it to [DevPanel](https://www.devpanel.com), where the app restores itself on deploy.

```
ddev devpanel-push                   # package, commit and push the site
ddev devpanel-push --replace-remote  # also overwrite the data of the already-deployed DevPanel site
```

Published as [duongsy1920/ddev-devpanel-push](https://github.com/duongsy1920/ddev-devpanel-push)
(tag `v0.1.0`, the version shown in the demo video). This folder is a copy of that repository;
install it with `ddev add-on get duongsy1920/ddev-devpanel-push`.

## How it works

DevPanel deploys an app by cloning its git repository and running the repository's own
`.devpanel/init.sh`. It does not run Composer or import data by itself. This add-on provides both
halves:

| Where | What |
|---|---|
| Your machine (`ddev devpanel-push`) | Exports the database to `.devpanel/dumps/db.sql.tgz` (a tar archive holding `db.sql`, the format DevPanel's "Import from Repository" reads) and the public files to `.devpanel/dumps/files.tgz` (without regenerable `styles/ css/ js/ php/`). Adds the DevPanel scripts to `.devpanel/`, commits, pushes. |
| DevPanel (`.devpanel/init.sh` → `re-config.sh`) | `composer install --no-dev`, then imports the dumps **only into an empty database** (or when `--replace-remote` asked for it, after backing up the current database), then `drush cache:rebuild`. |
| Drupal on DevPanel (`.devpanel/settings.devpanel.php`) | Reads the database credentials and hostname from DevPanel's environment variables. Included from `settings.php` only when `DP_HOSTNAME` is set, so DDEV keeps using `settings.ddev.php`. No credentials are committed. |

## Requirements

- DDEV ≥ 1.24, a Drupal project (`ddev config --project-type=drupal11`, any docroot).
- The project is a git repository with an `origin` on GitHub, GitLab or Bitbucket, and a clean
  working tree (the command refuses to push uncommitted work).
- For parity with DevPanel use Apache locally: `ddev config --webserver-type=apache-fpm`.

## Install

```bash
ddev add-on get duongsy1920/ddev-devpanel-push
git add .ddev && git commit -m "Add the devpanel-push add-on"
```

## First deploy

```bash
ddev devpanel-push
```

Then in the DevPanel console create a project from the repository and deploy its app with the
values the command prints:

| Setting | Value | Why |
|---|---|---|
| Project type | **PHP App** (Apache) | Matches DDEV `apache-fpm` |
| Source | **Import from Repository (Use files in .devpanel folder)** | For an app of another branch, "From scratch" also works: the scripts import into the empty database |
| Image Version | **PHP = DDEV's version** (e.g. 8.4) | `composer.lock` is resolved for it; DevPanel defaults to 8.0 |
| Web Root | **`/var/www/html/web`** (your docroot) | DevPanel defaults to `/var/www/html` |

## Updates

To let a push reach an already-deployed app, add the workflow from the app's **Webhook CD** tab to
`.github/workflows/` and the `DP_USERNAME` / `DP_ACCESS_TOKEN` repository secrets. Each push then
makes DevPanel pull the commit and run `.devpanel/re-config.sh` (hook in `.devpanel/config.yml`).

- `ddev devpanel-push` updates code and dependencies; **the site's data on DevPanel is kept**, so
  content edited on the server is never overwritten by accident.
- `ddev devpanel-push --replace-remote` commits a one-time `replace-token`. The DevPanel scripts back
  up the current database to `.logs/backup-before-replace-*.sql.gz`, replace it with the dump and
  restore the files, then remember the token so a re-run does not replace again.

## Customising the DevPanel scripts

Files in `.devpanel/` that still contain the `#ddev-generated` line belong to the add-on and are
refreshed on every push when a newer add-on version ships. Remove that line from a file to make it
yours; it is never touched again (the command prints "customised … keeping it").

## Troubleshooting and rollback

- Logs on DevPanel: open the app's Code Server, folder `.logs/`. `init.sh.log` is DevPanel's (stdout
  only); `devpanel-push-*.log` is the full log of the scripts, including the failing command.
- Roll back a `--replace-remote`: import the backup from `.logs/` on DevPanel
  (`gunzip -c .logs/backup-before-replace-….sql.gz | drush sql:cli`), or push an older dump with
  `--replace-remote`.
- Sites over 100 MB per archive are refused: git hosts reject large files. Use DevPanel's
  "Import from S3" for those.

## Limits

Drupal only (other project types get no `.devpanel/` scripts). Pushing commits a full database dump
to the repository: use a private repository and do not push databases holding real users' data.
