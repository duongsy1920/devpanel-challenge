'use strict';
// tools/check.ps1, the one verify entry point, run by Windows PowerShell 5.1 the way the user runs it.
// The pass side is the full run on the repo itself (check.ps1 with no arguments).
const { it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..', '..');
const CHECK = path.join(REPO, 'tools', 'check.ps1');
const BROKEN = path.join(__dirname, 'fixtures', 'check-broken');
const windowsOnly = { skip: process.platform !== 'win32' && 'Windows PowerShell 5.1 only' };
const runCheck = (...args) => spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', CHECK, ...args],
  { encoding: 'utf8', timeout: 300000 });
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

it('fails on the broken fixture tree, names every broken file and says how to fix each', windowsOnly, () => {
  const r = runCheck('-Root', BROKEN, '-SkipSelfTests');
  assert.strictEqual(r.status, 1, r.stdout + r.stderr);
  for (const f of ['bash part1-ddev-devpanel-push/broken.sh', 'bash part1-ddev-devpanel-push/commands/host/broken-noext',
    'helm part3-hindsight-ovh/values-ovh.yaml']) {
    assert.match(r.stdout, new RegExp(`FAIL ${esc(f)} -> \\S`), r.stdout);
  }
  for (const line of r.stdout.split(/\r?\n/).filter((l) => l.startsWith('FAIL'))) assert.match(line, / -> \S/, line);
  assert.match(r.stdout, /check\.ps1: \d+ check\(s\) failed/);
});

it('is ASCII only (Windows PowerShell 5.1 reads BOM-less UTF-8 as ANSI)', () => {
  const bytes = fs.readFileSync(CHECK);
  const at = bytes.findIndex((b) => b > 127);
  assert.strictEqual(at, -1, `non-ASCII byte at offset ${at}`);
});
