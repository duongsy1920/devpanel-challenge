'use strict';
/**
 * File checks shared by .claude/hooks/post-edit.js (one file) and tools/check.ps1 (whole tree):
 *   P1 (I9)  bash scripts: LF line endings, bash -n through Git Bash (bash on PATH is WSL here, F7)
 *   P2 (I10) Part 3 values-ovh.yaml: helm lint + helm template against the pinned upstream chart. The chart
 *            has no values schema (F8), so this catches YAML and rendering errors, not misspelled keys.
 *   P3 (I10) Part 3 own chart: helm lint + helm template with each ci/*-values.yaml and values-hindsight2.yaml;
 *            every render passes R1-R7 (render.js: I14, I16, I19, I21).
 * CLI: node tools/lib/checks.js [--root <dir>]  -> PASS/FAIL lines, exit 1 if anything failed.
 *      node tools/lib/checks.js --render|--podsec <rendered.yaml>...  -> R1-R5 | R6-R7 on rendered manifests.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const P = require('./policy.js');
const { checkRendered, checkPodSecurity } = require('./render.js');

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

// P3: value sets of the own chart. Each ci/*-values.yaml (chart-testing convention: the defaults need an
// existing Secret, so they are not rendered bare) and each install values file kept outside the chart.
function ownChartValueSets(dir, outside) {
  const ci = path.join(dir, 'ci');
  const sets = fs.existsSync(ci) ? fs.readdirSync(ci).filter((n) => /-values\.ya?ml$/.test(n)).sort().map((n) => path.join(ci, n)) : [];
  return [...sets, ...outside.filter((v) => fs.existsSync(v))];
}

function checkOwnChart(dir = path.join(P.PROJECT_DIR, P.OWN_CHART.dir), outside = P.OWN_CHART.values.map((v) => path.join(P.PROJECT_DIR, v))) {
  const problems = [];
  const errorLines = (r) => `${r.stderr}\n${r.stdout}`.split(/\r?\n/).filter((l) => /error/i.test(l)).join('\n');
  for (const v of ownChartValueSets(dir, outside)) {
    const label = `-f ${path.basename(path.dirname(v)) === 'ci' ? 'ci/' : ''}${path.basename(v)}`;
    const lint = spawnSync('helm', ['lint', dir, '-f', v], { encoding: 'utf8', maxBuffer: 1 << 26 });
    if (lint.error) problems.push(`helm lint ${label}: ${lint.error.message}`);
    else if (lint.status !== 0) problems.push(`helm lint ${label}: ${firstLines(errorLines(lint) || lint.stdout, 2)}`);
    const tpl = spawnSync('helm', ['template', P.OWN_CHART.release, dir, '-f', v], { encoding: 'utf8', maxBuffer: 1 << 26 });
    if (tpl.error || tpl.status !== 0) {
      problems.push(`helm template ${label}: ${firstLines(tpl.error ? tpl.error.message : (errorLines(tpl) || tpl.stderr), 2)}`);
      continue;
    }
    problems.push(...[...checkRendered(tpl.stdout), ...checkPodSecurity(tpl.stdout)].map((e) => `${label}: ${e}`));
  }
  return problems;
}

const isInside = (file, dir) => { const r = path.relative(dir, file); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };

/** True for a file of the own chart or one of its install values files: they share one check, P3. */
function isOwnChartFile(file) {
  const abs = path.resolve(file);
  return isInside(abs, path.join(P.PROJECT_DIR, P.OWN_CHART.dir)) || P.OWN_CHART.values.some((v) => same(abs, path.join(P.PROJECT_DIR, v)));
}

/** Checks one file; null when no check applies to it. */
function checkFile(file) {
  if (isOwnChartFile(file)) return { kind: 'chart', problems: checkOwnChart() };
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
  let ownChartDone = false;
  for (const file of walk(root)) {
    // The own chart is checked once, under its directory name, not once per file in it.
    const own = isOwnChartFile(file);
    if (own && ownChartDone) continue;
    const r = checkFile(file);
    if (!r) continue;
    if (own) ownChartDone = true;
    const rel = own ? P.OWN_CHART.dir : path.relative(root, file).replace(/\\/g, '/');
    if (r.problems.length) { failed++; lines.push(`FAIL ${r.kind} ${rel} -> ${r.problems.join('; ')}`); } else lines.push(`PASS ${r.kind} ${rel}`);
  }
  process.stdout.write(`${lines.join('\n')}\n`);
  process.exitCode = failed ? 1 : 0;
}

// Windows PowerShell 5.1 saves `helm template ... > x.yaml` as UTF-16LE with a BOM; read as UTF-8 it matched
// no rule and a failing render passed. Decode by the BOM.
function readText(file) {
  const b = fs.readFileSync(file);
  if (b[0] === 0xff && b[1] === 0xfe) return b.toString('utf16le', 2);
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return b.toString('utf8', 3);
  return b.toString('utf8');
}

// --render (R1-R5) and --podsec (R6-R7) on manifests already rendered: shows a fixture failing without a chart.
function renderCli(files, check, kind) {
  let failed = 0;
  for (const f of files) {
    const errs = check(readText(f));
    const rel = path.relative(process.cwd(), path.resolve(f)).replace(/\\/g, '/');
    if (errs.length) { failed++; process.stdout.write(`FAIL ${kind} ${rel} -> ${errs.join('\n  ')}\n`); } else process.stdout.write(`PASS ${kind} ${rel}\n`);
  }
  process.exitCode = failed ? 1 : 0;
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  if (argv[0] === '--render') renderCli(argv.slice(1), checkRendered, 'render');
  else if (argv[0] === '--podsec') renderCli(argv.slice(1), checkPodSecurity, 'podsec');
  else main(argv);
}
module.exports = { findGitBash, isBashScript, checkBashFile, checkHelmValues, checkRendered, checkPodSecurity, checkOwnChart, checkFile, walk };
