'use strict';
// `ddev devpanel-push` without options: code and the .devpanel/ kit go through git; data never does.
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { ADDON, sandbox, makeSite, git } = require('./helpers.js');

let sb;
beforeEach(() => { sb = sandbox(); });
afterEach(() => sb.cleanup());

const push = (...args) => sb.run(path.join(sb.site, '.ddev', 'commands', 'host', 'devpanel-push'), args);
const remoteFiles = () => git(sb.site, 'ls-tree', '-r', '--name-only', 'origin/main').trim().split('\n');
const KIT_FILES = ['config.yml', 'dp-import.bash', 'dp-import.sh', 'dp-restore.sh', 'init.sh', 're-config.sh', 'settings.devpanel.php'];

describe('plain push', () => {
  it('ships the kit, the .gitignore lines and the settings include; nothing under .devpanel/dumps', () => {
    makeSite(sb);
    fs.mkdirSync(path.join(sb.site, '.devpanel', 'dumps'), { recursive: true });
    fs.writeFileSync(path.join(sb.site, '.devpanel', 'dumps', 'stale.sql.gz'), 'local leftover');
    const r = push();
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const files = remoteFiles();
    for (const f of KIT_FILES) assert.ok(files.includes(`.devpanel/${f}`), `.devpanel/${f} pushed`);
    assert.deepStrictEqual(files.filter((f) => f.startsWith('.devpanel/dumps')), []);
    const ignore = git(sb.site, 'show', 'origin/main:.gitignore').split('\n');
    for (const line of ['/.devpanel/dumps/', '/dp-*-job.txt', '/dp-*-db.sql.gz', '/dp-*-files.tgz', '/web/dp-import-status/',
      '/.devpanel/salt.txt', '/web/cli-logs/']) {
      assert.ok(ignore.includes(line), `.gitignore has ${line}`);
    }
    assert.match(git(sb.site, 'show', 'origin/main:web/sites/default/settings.php'), /settings\.devpanel\.php/);
    const modes = git(sb.site, 'ls-tree', 'origin/main', '.devpanel/').trim().split('\n');
    for (const f of ['init.sh', 're-config.sh', 'dp-import.sh', 'dp-import.bash', 'dp-restore.sh']) {
      assert.ok(modes.some((l) => l.startsWith('100755') && l.endsWith(`.devpanel/${f}`)), `${f} is executable`);
    }
    assert.deepStrictEqual(sb.calls_().map((c) => c.name), [], 'no ddev, devpanel or curl call: code only');
    assert.match(r.stdout, /PHP 8\.4/);
    assert.match(r.stdout, /--setup/);
    assert.match(r.stdout, /--data/);
  });

  it('a second push with nothing new commits nothing', () => {
    makeSite(sb);
    assert.strictEqual(push().status, 0);
    const head = git(sb.site, 'rev-parse', 'HEAD');
    const r = push();
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(git(sb.site, 'rev-parse', 'HEAD'), head);
    assert.match(r.stdout, /nothing to commit/);
  });

  it('refuses to run with uncommitted changes', () => {
    makeSite(sb);
    fs.writeFileSync(path.join(sb.site, 'web', 'index.php'), '<?php // edited');
    const r = push();
    assert.strictEqual(r.status, 1);
    assert.match(r.stderr, /uncommitted changes/);
  });
});

describe('old repos that still track dumps', () => {
  it('stops tracking .devpanel/dumps, ignores it, pushes, and explains the history', () => {
    makeSite(sb, { trackedDumps: true });
    assert.ok(remoteFiles().includes('.devpanel/dumps/db.sql.tgz'), 'precondition: dumps tracked');
    const r = push();
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.deepStrictEqual(remoteFiles().filter((f) => f.startsWith('.devpanel/dumps')), []);
    assert.match(git(sb.site, 'log', '-1', '--format=%s', 'origin/main'), /Stop tracking DevPanel dumps/);
    assert.match(r.stdout, /still in this repository's history/);
    assert.match(r.stdout, /git filter-repo --path \.devpanel\/dumps --invert-paths/);
    assert.ok(fs.existsSync(path.join(sb.site, '.devpanel', 'dumps', 'db.sql.tgz')), 'local copies are left alone');
  });
});

describe('options', () => {
  it('--replace-remote stops and says it is now --replace', () => {
    makeSite(sb);
    const r = push('--replace-remote');
    assert.strictEqual(r.status, 1);
    assert.match(r.stderr, /now --replace/);
  });
  it('an unknown option stops', () => {
    makeSite(sb);
    const r = push('--bogus');
    assert.strictEqual(r.status, 1);
    assert.match(r.stderr, /unknown option/);
  });
  it('two modes at once stop', () => {
    makeSite(sb);
    const r = push('--data', '--replace');
    assert.strictEqual(r.status, 1);
    assert.match(r.stderr, /one of/);
  });
});

describe('the add-on as shipped', () => {
  const shipped = () => {
    const out = [];
    (function rec(dir) {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const f = path.join(dir, e.name);
        if (e.isDirectory()) rec(f); else out.push(path.relative(ADDON, f).replace(/\\/g, '/'));
      }
    })(ADDON);
    return out.filter((f) => !f.startsWith('tests/'));
  };
  it('never uses devpanel exec: the endpoint does not exist yet (INVARIANTS F1)', () => {
    for (const f of shipped()) assert.doesNotMatch(fs.readFileSync(path.join(ADDON, f), 'utf8'), /devpanel exec\b/, f);
  });
  it('never claims the status file or the uploads go away on a timer: only the next importer run sweeps them', () => {
    for (const f of shipped()) {
      assert.doesNotMatch(fs.readFileSync(path.join(ADDON, f), 'utf8'), /at the latest|within an hour|after an hour|longer than an hour/i, f);
    }
  });
  it('INSTALL.md section 9 shows the same restore command the add-on prints after a --replace', () => {
    const text = fs.readFileSync(path.join(ADDON, 'INSTALL.md'), 'utf8');
    const section = (text.split(/^## 9\. Roll back$/m)[1] || '').split(/^## /m)[0];
    const printed = /printf '(sh \S+dp-restore\.sh) %s'/.exec(fs.readFileSync(path.join(ADDON, 'devpanel-push', 'lib', 'remote.sh'), 'utf8'));
    assert.ok(printed, 'remote.sh prints a restore command');
    assert.ok(section.includes(`${printed[1]} 2`), `section 9 shows ${printed[1]} <time stamp>`);
    assert.ok(fs.existsSync(path.join(ADDON, 'devpanel-push', 'drupal', 'dp-restore.sh')), 'the kit has the script');
  });
  it('install.yaml installs every file under commands/ and devpanel-push/', () => {
    const listed = fs.readFileSync(path.join(ADDON, 'install.yaml'), 'utf8');
    for (const f of shipped().filter((x) => /^(commands|devpanel-push)\//.test(x))) assert.ok(listed.includes(`- ${f}`), f);
  });
});
