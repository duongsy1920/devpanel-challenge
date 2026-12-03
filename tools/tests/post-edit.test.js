'use strict';
// .claude/hooks/post-edit.js through its real interface (PostToolUse JSON on stdin), plus Git Bash lookup.
const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..', '..');
const POST = path.join(REPO, '.claude', 'hooks', 'post-edit.js');
const BROKEN = path.join(__dirname, 'fixtures', 'check-broken');
const PART1 = path.join(REPO, 'part1-ddev-devpanel-push');

function run(file, tool = 'Write') {
  const input = JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: tool, tool_input: { file_path: file },
    tool_response: {}, cwd: REPO });
  return spawnSync(process.execPath, [POST], { input, encoding: 'utf8', cwd: REPO, timeout: 120000 });
}

describe('P1 bash scripts: LF endings and bash -n through Git Bash', () => {
  it('exit 2 on a .sh file with a syntax error', () => {
    const r = run(path.join(BROKEN, 'part1-ddev-devpanel-push', 'broken.sh'));
    assert.strictEqual(r.status, 2, r.stderr);
    assert.match(r.stderr, /bash -n/);
  });
  it('exit 2 on an extensionless script with a #! line', () => {
    const r = run(path.join(BROKEN, 'part1-ddev-devpanel-push', 'commands', 'host', 'broken-noext'));
    assert.strictEqual(r.status, 2, r.stderr);
    assert.match(r.stderr, /bash -n/);
  });
  it('exit 2 on CRLF line endings (written at test time: .gitattributes would normalise a committed one)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-crlf-'));
    const file = path.join(dir, 'crlf.sh');
    fs.writeFileSync(file, '#!/usr/bin/env bash\r\necho ok\r\n');
    try {
      const r = run(file);
      assert.strictEqual(r.status, 2, r.stderr);
      assert.match(r.stderr, /CRLF/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  it('exit 0 on the three real Part 1 scripts', () => {
    for (const rel of ['commands/host/devpanel-push', 'devpanel-push/drupal/init.sh', 'devpanel-push/drupal/re-config.sh']) {
      const r = run(path.join(PART1, rel));
      assert.strictEqual(r.status, 0, `${rel}: ${r.stderr}`);
    }
  });
  it('exit 0 on an Edit payload with a backslash Windows path', () => {
    const r = run(`${REPO}\\part1-ddev-devpanel-push\\devpanel-push\\drupal\\init.sh`, 'Edit');
    assert.strictEqual(r.status, 0, r.stderr);
  });
});

describe('P2 Part 3 values: helm lint + helm template against the pinned chart', () => {
  it('exit 2 on broken values YAML', () => {
    const r = run(path.join(BROKEN, 'part3-hindsight-ovh', 'values-ovh.yaml'));
    assert.strictEqual(r.status, 2, r.stderr);
    assert.match(r.stderr, /helm (lint|template)/);
  });
  it('exit 0 on the real values-ovh.yaml', () => {
    const r = run(path.join(REPO, 'part3-hindsight-ovh', 'values-ovh.yaml'));
    assert.strictEqual(r.status, 0, r.stderr);
  });
});

describe('input', () => {
  it('reads stdin that starts with a UTF-8 BOM (Windows PowerShell 5.1 pipes add one)', () => {
    const input = `﻿${JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Write',
      tool_input: { file_path: path.join(BROKEN, 'part1-ddev-devpanel-push', 'broken.sh') }, cwd: REPO })}`;
    const r = spawnSync(process.execPath, [POST], { input, encoding: 'utf8', cwd: REPO });
    assert.strictEqual(r.status, 2, r.stderr);
    assert.match(r.stderr, /bash -n/);
  });
});

describe('other files', () => {
  it('exit 0 and silent on README.md', () => {
    const r = run(path.join(REPO, 'README.md'));
    assert.strictEqual(r.status, 0);
    assert.strictEqual(r.stderr, '');
  });
});

describe('Git Bash lookup (bash on PATH is WSL here, F7)', () => {
  it('finds bash.exe next to git, never System32 or WindowsApps', { skip: process.platform !== 'win32' }, () => {
    const { findGitBash } = require('../lib/checks.js');
    const gb = findGitBash();
    assert.ok(fs.existsSync(gb), gb);
    assert.doesNotMatch(gb, /system32|windowsapps/i);
  });
  it('GIT_BASH pointing to a missing file fails and says how to fix it', () => {
    const { findGitBash } = require('../lib/checks.js');
    const saved = process.env.GIT_BASH;
    process.env.GIT_BASH = path.join(os.tmpdir(), 'no-such-bash.exe');
    try { assert.throws(() => findGitBash(), /GIT_BASH/); } finally {
      if (saved === undefined) delete process.env.GIT_BASH; else process.env.GIT_BASH = saved;
    }
  });
});
