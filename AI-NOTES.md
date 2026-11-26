# AI-usage notes

Tools: Claude Code (agent in the terminal, with `CLAUDE.md` rules), working on screen under Screenshot Monitor.

How I work with it: I describe the goal, the agent reads the relevant docs/code and proposes a plan, I approve or correct the plan, it implements in small steps, the tests must pass before a step is called done, and I review every diff before committing.

## Where the AI was wrong (and how it was caught)

| # | Part | What the AI assumed | How it was caught | Fix |
|---|---|---|---|---|
| 1 | 1 | The first version built `files.tgz` with `ddev exec tar` and then immediately size-checked and `git add`-ed it on the host, assuming a file written in the container is instantly visible on the host. | Manual run on Windows: the size check listed only `db.sql.tgz`, and `git status` showed `files.tgz` untracked after the push. | On macOS/Windows DDEV syncs the project with Mutagen, asynchronously. Added `ddev mutagen sync` after each cross-boundary write (host → container before `tar`, container → host before the size check and commit), and a hard failure if an expected archive is missing. |
| 2 | 1 | Early research produced the database dump as `db.sql.gz` (what `ddev export-db` emits). | Reading DevPanel's "Importing Apps" docs: the import expects `/.devpanel/dump/db.sql.tgz`, a tar archive containing `db.sql`. | Export plain SQL, then `tar -czf db.sql.tgz db.sql` inside the container. |
| 3 | 1 | The command followed the docs and wrote the archives to `/.devpanel/dump/`. | Opening the app's Deploy screen in the console: "Import from Repository (Use files in .devpanel folder)" fixes the paths to `.devpanel/dumps/db.sql.tgz` and `.devpanel/dumps/files.tgz` (plural). The docs are out of date. | `DUMP_DIR=.devpanel/dumps`; the README notes the docs/console mismatch. Lesson: verify against the product, not only the docs. |
| 4 | 1 | Assumed DevPanel itself imports `.devpanel/dumps/*` and builds the app, so pushing the two archives was enough. | First real deploy (PHP App / Apache, PHP 8.3): every URL returned a PHP fatal error, `vendor/autoload_runtime.php` missing. Reading DevPanel's public templates (`devpanel-demo/wordpress`, `devpanel/starshot`) showed the repo's own `.devpanel/` scripts do the work: `re-config.sh`/`init.sh` run `composer install`, extract `files.tgz`, import `db.sql.tgz` only when the database is empty, and `settings.devpanel.php` reads `DB_*`/`DP_HOSTNAME` from the environment. | The add-on must also install a Drupal `.devpanel/` kit (written for this project, not copied) when the repo has none. |

## Key prompts

- 
