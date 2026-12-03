#!/usr/bin/env node
'use strict';
/**
 * Git pre-commit (INVARIANTS I1, I2). Reads only what is staged (added, copied, modified, renamed):
 *   PC1 a path that is a dump or credential file (also when force-added past .gitignore)
 *   PC2 a file over 2 MB (a dump with an innocent name)
 *   PC3 an added line that matches a secret pattern; the value itself is never printed
 * Cannot see: commits made with --no-verify, clones without core.hooksPath, binary content,
 * secrets of unknown format, anything already in history.
 */
const { execFileSync } = require('child_process');
const P = require('../tools/lib/policy.js');

const git = (args) => execFileSync('git', ['-c', 'core.quotepath=off', ...args], { encoding: 'utf8', maxBuffer: 1 << 28 });
const problems = [];

const names = git(['diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR']).split('\0').filter(Boolean);
for (const name of names) {
  if (P.isDumpOrCredentialPath(name)) problems.push(`${name}: dump or credential file (PC1)`);
  const size = Number(git(['cat-file', '-s', `:${name}`]).trim());
  if (size > P.SIZE_LIMIT_BYTES) {
    problems.push(`${name}: ${(size / 1048576).toFixed(1)} MB, over the ${P.SIZE_LIMIT_BYTES / 1048576} MB limit (PC2)`);
  }
}

let file = null;
let line = 0;
for (const l of git(['diff', '--cached', '--no-color', '--no-ext-diff', '-U0', '--diff-filter=ACMR']).split('\n')) {
  if (l.startsWith('+++ ')) { file = l.slice(4).replace(/^b\//, ''); continue; }
  const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(l);
  if (hunk) { line = Number(hunk[1]); continue; }
  if (l.startsWith('+')) {
    const id = P.findSecret(l.slice(1));
    if (id) problems.push(`${file}:${line}: looks like a secret (${id}) (PC3)`);
    line++;
  }
}

if (problems.length) {
  process.stderr.write(`pre-commit blocked this commit (INVARIANTS I1, I2):\n  ${problems.join('\n  ')}\n`
    + 'Unstage with: git restore --staged <file>. Secrets go into a Kubernetes Secret or a git-excluded local file;'
    + ' data reaches an app with devpanel upload.\n');
  process.exit(1);
}
