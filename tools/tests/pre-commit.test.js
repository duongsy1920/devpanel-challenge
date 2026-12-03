'use strict';
// .githooks/pre-commit run by git itself, in throwaway repos whose core.hooksPath is this repo's .githooks.
const { describe, it, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const FAKE = require('./fakes.js');

const REPO = path.resolve(__dirname, '..', '..');
const HOOKS = path.join(REPO, '.githooks');
const temps = [];
after(() => temps.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function repo() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-precommit-'));
  temps.push(d);
  const git = (...a) => spawnSync('git', a, { cwd: d, encoding: 'utf8' });
  git('init', '-q');
  for (const [k, v] of [['user.name', 'harness-test'], ['user.email', 'harness-test@example.invalid'],
    ['core.hooksPath', HOOKS], ['core.autocrlf', 'false'], ['commit.gpgsign', 'false']]) git('config', k, v);
  const put = (rel, content) => {
    const f = path.join(d, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, content);
  };
  return { d, git, put };
}
function commit(files, { addArgs = [], setup } = {}) {
  const r = repo();
  if (setup) setup(r);
  for (const [rel, content] of Object.entries(files)) r.put(rel, content);
  r.git('add', ...addArgs, '--', ...Object.keys(files));
  return r.git('commit', '-q', '-m', 'test');
}
const blocked = (r, re) => {
  assert.notStrictEqual(r.status, 0, `commit went through: ${r.stdout}${r.stderr}`);
  assert.match(r.stderr, re);
  assert.match(r.stderr, /git restore --staged/);
};

describe('PC1 dump and credential paths are blocked', () => {
  for (const rel of ['db.sql', '.devpanel/dumps/files.tgz', 'backup/site.sql.gz', 'prod.env', 'kubeconfig-prod']) {
    it(`blocks ${rel}`, () => blocked(commit({ [rel]: 'x\n' }), /PC1/));
  }
  it('blocks a dump force-added past .gitignore', () => {
    const r = commit({ 'site/db.sql.tgz': 'x' }, { addArgs: ['-f'], setup: (x) => {
      x.put('.gitignore', '*.tgz\n'); x.git('add', '.gitignore'); x.git('commit', '-q', '-m', 'ignore');
    } });
    blocked(r, /site\/db\.sql\.tgz.*PC1/);
  });
});

describe('PC2 files over 2 MB are blocked', () => {
  it('blocks a 3 MB file with an innocent name', () => blocked(commit({ 'notes.txt': 'a'.repeat(3 * 1024 * 1024) }), /notes\.txt.*PC2/));
});

describe('PC3 added lines that look like secrets are blocked, and the value is never printed', () => {
  for (const [id, value] of Object.entries(FAKE)) {
    it(`blocks ${id}`, () => {
      const r = commit({ 'config/app.yaml': `name: demo\n${value}\n` });
      blocked(r, new RegExp(`config/app\\.yaml:2: .*\\(${id}\\)`));
      assert.ok(!r.stderr.includes(value.trim()), 'the secret value must not be printed');
    });
  }
});

describe('commits that must go through', () => {
  it('a clean commit', () => {
    const r = commit({ 'README.md': '# ok\n', 'run.sh': '#!/bin/sh\necho ok\n' });
    assert.strictEqual(r.status, 0, r.stderr);
  });
  it('a commit that removes a secret line (only added lines are checked)', () => {
    const r = repo();
    r.put('a.txt', `keep\n${FAKE['anthropic-key']}\n`);
    r.git('add', 'a.txt');
    r.git('commit', '-q', '--no-verify', '-m', 'seed'); // seeding the throwaway repo past the hook on purpose
    r.put('a.txt', 'keep\n');
    r.git('add', 'a.txt');
    const c = r.git('commit', '-q', '-m', 'remove the secret');
    assert.strictEqual(c.status, 0, c.stderr);
  });
  it('a commit that deletes a dump (deleted paths are not checked)', () => {
    const r = repo();
    r.put('db.sql', 'x\n');
    r.git('add', 'db.sql');
    r.git('commit', '-q', '--no-verify', '-m', 'seed');
    r.git('rm', '-q', 'db.sql');
    const c = r.git('commit', '-q', '-m', 'remove the dump');
    assert.strictEqual(c.status, 0, c.stderr);
  });
});

describe('executable bit (AI-NOTES #6: on Windows a pathspec commit drops +x)', () => {
  const modeOk = (lsFiles) => /^100755 /.test(lsFiles);
  it('the mode check tells 100644 from 100755 (fixture)', () => {
    const r = repo();
    r.put('hook.sh', '#!/bin/sh\n');
    r.git('add', 'hook.sh');
    assert.ok(!modeOk(r.git('ls-files', '-s', 'hook.sh').stdout));
    r.git('update-index', '--chmod=+x', 'hook.sh');
    assert.ok(modeOk(r.git('ls-files', '-s', 'hook.sh').stdout));
  });
  it('.githooks/pre-commit is 100755 in the index once tracked', (t) => {
    const r = spawnSync('git', ['ls-files', '-s', '--', '.githooks/pre-commit'], { cwd: REPO, encoding: 'utf8' });
    if (!r.stdout.trim()) return t.skip('not tracked yet: commit it with git add --chmod=+x .githooks/pre-commit');
    assert.ok(modeOk(r.stdout), 'run: git add --chmod=+x .githooks/pre-commit');
  });
});
