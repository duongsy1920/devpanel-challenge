# Part 1 – Installation guide: move a DDEV Drupal site to DevPanel

What you get: one command, `ddev devpanel-push`, that packages a local Drupal site (database +
uploaded files) into its git repository in the format DevPanel imports, and pushes it. On DevPanel
the site restores itself on the first deploy; later pushes update the code and keep the server's
content unless you ask to replace it (`--replace-remote`).

Technical background: [README.md](README.md).

## 1. Before you start

| You need | Check |
|---|---|
| DDEV 1.24 or newer, with Docker running | `ddev version` |
| A Drupal 10/11 site in DDEV (any docroot, e.g. `web`) | `ddev describe` shows it running |
| Apache in DDEV, like DevPanel's PHP App | `ddev config --webserver-type=apache-fpm` |
| The site in git, pushed to an empty **private** GitHub repository (`origin`) | `git remote -v` |
| A DevPanel account, and DevPanel connected to GitHub with a token that can read this repository | DevPanel console → Workspaces |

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
ddev add-on get duongsy1920/ddev-devpanel-push
# or from a copy of this folder:  ddev add-on get <path>/part1-ddev-devpanel-push
git status                       # the add-on adds files under .ddev/ only
git add . && git commit -m "Add the devpanel-push add-on"
```

## 3. Package and push the site

```bash
ddev devpanel-push
```

It refuses to run with uncommitted changes, then:
- exports the database to `.devpanel/dumps/db.sql.tgz` and the uploaded files to `.devpanel/dumps/files.tgz`;
- adds the DevPanel scripts to `.devpanel/` and one include line to `settings.php`;
- commits and pushes, then prints the DevPanel settings to use.

Expected end of the output:

```
Done. For a first deploy, create the DevPanel app for this branch with:
  Project type:  PHP App (Apache)
  Source:        Import from Repository (Use files in .devpanel folder)
  Image Version: PHP 8.4   (same as DDEV; composer.lock was resolved for it)
  Web Root:      /var/www/html/web
```

## 4. First deploy on DevPanel

1. DevPanel console → your workspace → **Projects → Create From Scratch** → pick the GitHub repository.
2. Deploy the `main` application with exactly the printed values: **PHP App (Apache)**, **Import from
   Repository (Use files in .devpanel folder)**, the **PHP version** and **web root** printed above.
3. Wait for the deploy to reach 100 % (a few minutes). DevPanel creates the database, clones the
   repository and runs `.devpanel/init.sh`: Composer install, then the database and files are imported.
4. Open the application URL: the same pages, content and images as on your machine.

If the browser shows a certificate warning right after the deploy, the HTTPS certificate is still
being issued: wait a minute and reload.

## 5. Automatic updates (Webhook CD)

1. DevPanel → the app → **Webhook CD** → copy the workflow it shows.
2. Save it in the site as `.github/workflows/devpanel.yml`.
3. GitHub → repository → Settings → Secrets and variables → Actions: add `DP_USERNAME` (your
   **GitHub username**, not your email) and `DP_ACCESS_TOKEN` (the token DevPanel uses for the repository).
4. `git add . && git commit -m "Notify DevPanel on push" && git push`.

Every push now runs the workflow, which calls DevPanel; DevPanel pulls the commit and runs
`.devpanel/re-config.sh` (visible in the app's **Activities**).

## 6. Day-to-day use

| You want | Command | What happens on DevPanel |
|---|---|---|
| Ship code and dependency changes | `ddev devpanel-push` | Composer install and cache rebuild; **the server's content is kept** |
| Publish your local content on purpose | `ddev devpanel-push --replace-remote` | The current database is backed up to `.logs/backup-before-replace-*.sql.gz`, then replaced by your dump; files are restored |

## 7. Check it worked

- The deploy or webhook entry in the app's **Activities** says *Successfully*.
- The site shows the expected content (after `--replace-remote`: your local edits).
- On DevPanel, the app's Code Server → folder `.logs/` → `devpanel-push-*.log`: the full log of the
  scripts, ending without an error.

## 8. Roll back

- Undo a `--replace-remote`: in the app's Code Server terminal,
  `gunzip -c .logs/backup-before-replace-<time>.sql.gz | drush sql:cli`.
- Undo a code change: `git revert <commit> && git push` (the webhook redeploys).
- Remove the add-on from a site: `ddev add-on remove devpanel-push`, then delete `.devpanel/` and the
  DevPanel include lines at the end of `settings.php` if you no longer deploy to DevPanel.

## 9. Common problems

| Symptom | Cause and fix |
|---|---|
| `Error: uncommitted changes` | Commit or stash your work first; the push then contains only the dump |
| `Error: no 'origin' remote` | `git remote add origin <repository URL>` |
| Deploy fails, or every page shows a PHP error about `vendor/autoload` | The PHP version on DevPanel differs from DDEV's: redeploy with the printed PHP version |
| Deploy stays pending ~10 min then fails; the log shows a Helm timeout | The cloud provider could not create the storage volume (OVH error 413): an infrastructure issue; deploy again |
| `files.tgz is … MB` and the command stops | Archives over 100 MB do not belong in git: use DevPanel's S3 import for large sites |
| A push does not update the site | Check the workflow file and the two secrets, and the app's **Activities** |
| Webhook fails at once; the log shows `URL rejected: Port number was not a decimal number` | `DP_USERNAME` contains an email: DevPanel puts it in the git URL and the `@` breaks it. Set it to the GitHub username and re-run the workflow (Actions → Re-run jobs) |
| `ddev add-on get` says *Use `ddev restart` to enable devpanel-push* | Not needed for this add-on: `ddev devpanel-push` works right away |
