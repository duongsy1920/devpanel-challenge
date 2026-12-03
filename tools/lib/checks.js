'use strict';
/**
 * File checks shared by .claude/hooks/post-edit.js (one file) and tools/check.ps1 (whole tree):
 *   P1 (I9)  bash scripts: LF line endings, bash -n through Git Bash (bash on PATH is WSL here, F7)
 *   P2 (I10) Part 3 values: helm lint + helm template against the pinned upstream chart. The chart has
 *            no values schema (F8), so this catches YAML and rendering errors, not misspelled keys.
 * CLI: node tools/lib/checks.js [--root <dir>]  -> PASS/FAIL lines, exit 1 if anything failed.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const P = require('./policy.js');

const WIN = process.platform === 'win32';
const same = (a, b) => (WIN ? a.toLowerCase() === b.toLowerCase() : a === b);

function findGitBash() {
  if (process.env.GIT_BASH) {
    if (fs.existsSync(process.env.GIT_BASH)) return process.env.GIT_BASH;
    throw new Error(`GIT_BASH=${process.env.GIT_BASH} does not exist: point it at Git for Windows' bin\\bash.exe or unset it`);
  }
  if (!WIN) return 'bash';
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir || !fs.existsSync(path.join(dir, 'git.exe'))) continue;
    let d = dir;
    for (let up = 0; up < 4; up++, d = path.dirname(d)) {
      const candidate = path.join(d, 'bin', 'bash.exe');
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  throw new Error('Git Bash not found (bash on PATH is WSL): install Git for Windows, or set GIT_BASH to its bin\\bash.exe');
}

function isBashScript(file) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.sh' || ext === '.bash') return true;
  if (ext !== '') return false;
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(128);
    const n = fs.readSync(fd, buf, 0, 128, 0);
    fs.closeSync(fd);
    return /^#!\S*(\/|\s)(env\s+)?(bash|sh)\b/.test(buf.toString('utf8', 0, n));
  } catch { return false; }
}

const firstLines = (text, n = 3) => String(text || '').trim().split(/\r?\n/).filter(Boolean).slice(0, n).join(' | ');

function checkBashFile(file) {
  const problems = [];
  if (fs.readFileSync(file).includes('\r\n')) problems.push('CRLF line endings: bash scripts must use LF (.gitattributes); re-save with LF');
  let bash;
  try { bash = findGitBash(); } catch (e) { return [...problems, e.message]; }
  const r = spawnSync(bash, ['-n', file], { encoding: 'utf8' });
  if (r.error) problems.push(`could not run Git Bash: ${r.error.message}`);
  else if (r.status !== 0) problems.push(`bash -n: ${firstLines(r.stderr || r.stdout)}`);
  return problems;
}

function chartDir() {
  const { ref, version } = P.HINDSIGHT_CHART;
  const dest = path.join(P.CACHE_DIR, `hindsight-${version}`);
  const dir = path.join(dest, 'hindsight');
  if (fs.existsSync(path.join(dir, 'Chart.yaml'))) return { dir };
  fs.mkdirSync(dest, { recursive: true });
  const r = spawnSync('helm', ['pull', ref, '--version', version, '--untar', '-d', dest], { encoding: 'utf8' });
  if (r.status !== 0 || !fs.existsSync(path.join(dir, 'Chart.yaml'))) {
    return { error: `cannot pull ${ref} ${version} (${firstLines(r.stderr || (r.error && r.error.message), 1)}): run tools/check.ps1 once with network access` };
  }
  return { dir };
}

function checkHelmValues(file) {
  const chart = chartDir();
  if (chart.error) return [chart.error];
  const problems = [];
  for (const args of [['lint', chart.dir, '-f', file], ['template', P.HINDSIGHT_CHART.release, chart.dir, '-f', file]]) {
    const r = spawnSync('helm', args, { encoding: 'utf8', maxBuffer: 1 << 26 });
    if (r.error) problems.push(`helm ${args[0]}: ${r.error.message}`);
    else if (r.status !== 0) {
      const errs = `${r.stderr}\n${r.stdout}`.split(/\r?\n/).filter((l) => /error/i.test(l));
      problems.push(`helm ${args[0]}: ${firstLines(errs.join('\n') || r.stderr || r.stdout, 2)}`);
    }
  }
  return problems;
}

/** Checks one file; null when no check applies to it. */
function checkFile(file) {
  if (P.HINDSIGHT_CHART.valuesRe.test(file.replace(/\\/g, '/'))) return { kind: 'helm', problems: checkHelmValues(file) };
  if (fs.existsSync(file) && fs.statSync(file).isFile() && isBashScript(file)) return { kind: 'bash', problems: checkBashFile(file) };
  return null;
}

/** All files under root, skipping .git, node_modules, .cache and (unless root is inside it) the fixtures. */
function walk(root) {
  const fixtures = path.join(P.PROJECT_DIR, 'tools', 'tests', 'fixtures');
  const rootInFixtures = same(path.resolve(root), fixtures) || path.resolve(root).toLowerCase().startsWith(`${fixtures.toLowerCase()}${path.sep}`);
  const out = [];
  (function rec(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (['.git', 'node_modules', '.cache'].includes(e.name)) continue;
        if (!rootInFixtures && same(f, fixtures)) continue;
        rec(f);
      } else if (e.isFile()) out.push(f);
    }
  })(path.resolve(root));
  return out;
}

function main(argv) {
  const i = argv.indexOf('--root');
  const root = path.resolve(i >= 0 ? argv[i + 1] : P.PROJECT_DIR);
  const lines = [];
  let failed = 0;
  try { lines.push(`PASS tool git-bash ${findGitBash()}`); } catch (e) { failed++; lines.push(`FAIL tool git-bash -> ${e.message}`); }
  for (const file of walk(root)) {
    const r = checkFile(file);
    if (!r) continue;
    const rel = path.relative(root, file).replace(/\\/g, '/');
    if (r.problems.length) { failed++; lines.push(`FAIL ${r.kind} ${rel} -> ${r.problems.join('; ')}`); } else lines.push(`PASS ${r.kind} ${rel}`);
  }
  process.stdout.write(`${lines.join('\n')}\n`);
  process.exitCode = failed ? 1 : 0;
}

if (require.main === module) main(process.argv.slice(2));
module.exports = { findGitBash, isBashScript, checkBashFile, checkHelmValues, checkFile, walk };
