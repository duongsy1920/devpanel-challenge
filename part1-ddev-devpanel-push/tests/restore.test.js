'use strict';
// .devpanel/dp-restore.sh, typed by a developer in the app's Code Server terminal to undo a --replace:
// `sh /var/www/html/.devpanel/dp-restore.sh <time stamp>`. Stubs stand in for mysql, sudo and drush.
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { spawn, spawnSync } = require('child_process');
const { sandbox, makeApp, makeUpload, runImporter, statusOf, posix, shell, DB_ENV } = require('./helpers.js');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const T1 = '20261201-090000';
const T2 = '20261202-100000';

let sb;
beforeEach(() => {
  sb = sandbox();
  makeApp(sb);
  fs.mkdirSync(path.join(sb.app, '.logs'), { recursive: true });
  fs.writeFileSync(path.join(sb.app, '.logs', 'dp-import.docroot'), 'web\n');
});
afterEach(() => sb.cleanup());

const logsDir = () => path.join(sb.app, '.logs');
const filesDir = () => path.join(sb.app, 'web', 'sites', 'default', 'files');
const tables = (list) => fs.writeFileSync(path.join(sb.db, 'tables'), list.map((t) => `${t}\n`).join(''));
const sqlCalls = () => sb.calls_().filter((c) => c.name === 'mysql' && !c.args.includes('SHOW TABLES'));
const lockPath = () => path.join(logsDir(), 'dp-import.lock');
function dbBackup(t, sql = 'CREATE TABLE `old_node` (nid int);\n') {
  const f = path.join(logsDir(), `backup-before-replace-${t}.sql.gz`);
  fs.writeFileSync(f, zlib.gzipSync(sql));
  return f;
}
function filesBackup(t, files) {
  const src = fs.mkdtempSync(path.join(sb.root, 'old-files-'));
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(src, name)), { recursive: true });
    fs.writeFileSync(path.join(src, name), content);
  }
  // A relative archive name: GNU tar reads "C:/..." as host:path, a remote archive.
  const r = sb.bash(`tar -czf "files-before-replace-${t}.tgz" -C "${posix(src)}" .`, { cwd: logsDir() });
  if (r.status !== 0) throw new Error(`tar: ${r.stderr}`);
}
/** The site as it is after a --replace: its tables and its files folder. */
function currentSite() {
  tables(['node', 'users']);
  fs.writeFileSync(path.join(filesDir(), 'new.png'), 'new');
}
const restoreArgs = (args) => [posix(path.join(sb.app, '.devpanel', 'dp-restore.sh')), ...args];
/** As typed in the app's terminal, from another folder: sh /var/www/html/.devpanel/dp-restore.sh <time stamp> */
function restore(...args) {
  return spawnSync(shell().sh, restoreArgs(args),
    { cwd: sb.root, env: { ...sb.env, ...DB_ENV, DP_RESTORE_BEAT: '1' }, encoding: 'utf8', timeout: 60000 });
}
const filesNow = () => {
  const out = [];
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(path.join(d, e.name), `${rel}${e.name}/`);
      else out.push(`${rel}${e.name}`);
    }
  };
  walk(filesDir(), '');
  return out.sort();
};

describe('restore: choosing what to restore', () => {
  it('without a time stamp it lists the restore points, newest first, and changes nothing', () => {
    dbBackup(T1);
    dbBackup(T2);
    filesBackup(T2, { 'old.png': 'old' });
    currentSite();
    const r = restore();
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const lines = r.stdout.split('\n');
    const i2 = lines.findIndex((l) => l.includes(T2));
    const i1 = lines.findIndex((l) => l.includes(T1));
    assert.ok(i2 >= 0 && i1 > i2, `newest first:\n${r.stdout}`);
    assert.match(lines[i2], /database.*files/);
    assert.doesNotMatch(lines[i1], /files/);
    assert.match(r.stdout, new RegExp(`sh \\S+/\\.devpanel/dp-restore\\.sh ${T2}`), 'shows the command to type');
    assert.match(r.stdout, /Nothing was restored/);
    assert.deepStrictEqual(sqlCalls(), []);
    assert.deepStrictEqual(filesNow(), ['new.png']);
  });

  it('a time stamp without a backup is refused, and the restore points are listed', () => {
    dbBackup(T1);
    currentSite();
    const r = restore(T2);
    assert.strictEqual(r.status, 1);
    assert.match(r.stderr, new RegExp(`no backup with the time stamp ${T2}`));
    assert.match(r.stdout + r.stderr, new RegExp(T1));
    assert.deepStrictEqual(sqlCalls(), []);
    assert.deepStrictEqual(filesNow(), ['new.png']);
  });

  it('anything but a time stamp is refused before a file name is built from it', () => {
    dbBackup(T1);
    currentSite();
    for (const bad of ['../../etc/passwd', 'latest', `${T1}; rm -rf /`, '2026120-090000']) {
      const r = restore(bad);
      assert.strictEqual(r.status, 1, bad);
      assert.match(r.stderr, /time stamp/);
    }
    assert.deepStrictEqual(sqlCalls(), []);
  });
});

describe('restore: the way back', () => {
  it('restores the database and the files of that time stamp, and the next import can run', () => {
    dbBackup(T2, 'CREATE TABLE `old_node` (nid int);\nINSERT INTO `old_node` VALUES (7);\n');
    filesBackup(T2, { 'old.png': 'old', 'docs/a.pdf': 'pdf' });
    currentSite();
    const r = restore(T2);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const sql = sqlCalls();
    assert.match(sql[0].stdin, /DROP TABLE IF EXISTS `node`;[\s\S]*DROP TABLE IF EXISTS `users`;/, 'every current table dropped first');
    assert.match(sql[1].stdin, /INSERT INTO `old_node` VALUES \(7\)/, 'then the backup loaded');
    assert.deepStrictEqual(filesNow(), ['docs/a.pdf', 'old.png'], 'the folder holds exactly the backed-up files');
    assert.ok(sb.calls_().some((c) => c.name === 'sudo' && c.args.slice(0, 4).join(' ') === '-n chown -R www-data:www-data'
      && c.args[4].endsWith('/web/sites/default/files')), 'the files belong to the web server again');
    assert.ok(sb.calls_().some((c) => c.name === 'drush' && c.args.join(' ') === '-y cache:rebuild'));
    assert.match(r.stdout, new RegExp(`Restore OK: the database and the files from ${T2}`));
    assert.ok(!fs.existsSync(lockPath()), 'the lock is released');
    const id = makeUpload(sb, { mode: 'replace' });
    runImporter(sb);
    assert.strictEqual(statusOf(sb, id).state, 'ok', 'an import after a restore is not blocked');
  });

  it('with only a database backup (the files folder was empty then) it restores the database and leaves the files', () => {
    dbBackup(T2);
    currentSite();
    const r = restore(T2);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.strictEqual(sqlCalls().length, 2);
    assert.deepStrictEqual(filesNow(), ['new.png']);
    assert.match(r.stdout, /no files backup/i);
  });

  it('a broken database backup is refused before anything is dropped', () => {
    fs.writeFileSync(path.join(logsDir(), `backup-before-replace-${T2}.sql.gz`), 'not gzip');
    filesBackup(T2, { 'old.png': 'old' });
    currentSite();
    const r = restore(T2);
    assert.strictEqual(r.status, 1);
    assert.match(r.stderr, /not a valid gzip file.*nothing was changed/);
    assert.deepStrictEqual(sqlCalls(), []);
    assert.deepStrictEqual(filesNow(), ['new.png']);
  });

  it('a broken files archive is refused before anything is dropped', () => {
    dbBackup(T2);
    fs.writeFileSync(path.join(logsDir(), `files-before-replace-${T2}.tgz`), 'not a tar');
    currentSite();
    const r = restore(T2);
    assert.strictEqual(r.status, 1);
    assert.match(r.stderr, /not a valid archive.*nothing was changed/);
    assert.deepStrictEqual(sqlCalls(), []);
    assert.deepStrictEqual(filesNow(), ['new.png']);
  });

  it('a failure after the drop says the same command can run again', () => {
    dbBackup(T2);
    currentSite();
    fs.writeFileSync(path.join(sb.db, 'import-fails'), '');
    const r = restore(T2);
    assert.strictEqual(r.status, 1);
    assert.match(r.stderr, /failed at step database/);
    assert.match(r.stderr, new RegExp(`run sh \\S+/\\.devpanel/dp-restore\\.sh ${T2} again`));
    assert.ok(!fs.existsSync(lockPath()), 'the lock is released after a failure too');
  });
});

describe('restore: never beside an import', () => {
  it('while an import holds the lock it changes nothing', () => {
    dbBackup(T2);
    currentSite();
    fs.mkdirSync(lockPath());
    const r = restore(T2);
    assert.strictEqual(r.status, 1);
    assert.match(r.stderr, /an import or a restore is running/);
    assert.deepStrictEqual(sqlCalls(), []);
    assert.ok(fs.existsSync(lockPath()), 'the other run keeps its lock');
  });

  it('a long restore keeps the lock fresh, so an import cannot start beside it', async () => {
    dbBackup(T2);
    currentSite();
    sb.handler('mysql', `
case " $* " in *"SHOW TABLES"*) cat "$FAKE_DB/tables" 2>/dev/null; exit 0 ;; esac
sql="$(cat)"
case "$sql" in *"DROP TABLE"*) : > "$FAKE_DB/tables"; exit 0 ;; esac
for i in $(seq 300); do [ -f "$FAKE_DB/release" ] && break; sleep 0.1; done
printf 'old_node\\n' > "$FAKE_DB/tables"`);
    // stdin closed, as a terminal never leaves a pipe open: the command stubs read their stdin.
    const child = spawn(shell().sh, restoreArgs([T2]),
      { cwd: sb.app, env: { ...sb.env, ...DB_ENV, DP_RESTORE_BEAT: '0.2' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    const exited = new Promise((resolve) => child.on('exit', resolve));
    try {
      for (let i = 0; i < 200 && sqlCalls().length < 2; i++) await sleep(100);
      assert.strictEqual(sqlCalls().length, 2, 'the restore is loading the database');
      const old = new Date(Date.now() - 3 * 3600 * 1000);
      fs.utimesSync(lockPath(), old, old);
      await sleep(1500);
      assert.ok(Date.now() - fs.statSync(lockPath()).mtimeMs < 60000, 'the heartbeat touched the lock');
      const id = makeUpload(sb, { mode: 'replace' });
      runImporter(sb);
      assert.strictEqual(statusOf(sb, id), null, 'the import found a live lock and changed nothing');
    } finally {
      fs.writeFileSync(path.join(sb.db, 'release'), '');
      assert.strictEqual(await Promise.race([exited, sleep(15000)]), 0, out);
    }
    assert.match(out, /Restore OK/);
  });
});
