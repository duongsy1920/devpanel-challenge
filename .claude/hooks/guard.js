#!/usr/bin/env node
'use strict';
/**
 * PreToolUse guard for Bash | PowerShell | Edit | Write. Rules G0-G13: INVARIANTS.md.
 * Contract (code.claude.com/docs/en/hooks): JSON on stdin.
 *   deny: exit 2, reason on stderr (shown to Claude; stops the call before permission rules apply)
 *   ask:  exit 0, {"hookSpecificOutput":{"permissionDecision":"ask"}} (the user decides)
 *   pass: exit 0, no output (permission rules still apply)
 * It reads command text: variables, aliases, functions and generated scripts get past it, so cluster
 * RBAC and the git pre-commit hook stay the real boundaries. Any internal error asks the user (G0).
 */
const fs = require('fs');
const path = require('path');
const P = require('../../tools/lib/policy.js');

const RULE_TO_INVARIANT = { G0: 'I6', G1: 'I12', G2: 'I5', G3: 'I4', G4: 'I3', G5: 'I3', G6: 'I2', G7: 'I1',
  G8: 'I7', G9: 'I8', G10: 'I6', G11: 'I12', G12: 'I2', G13: 'I6' };
const PAIRS = `use --context kong@ovh-mks -n ${P.TARGETS['kong@ovh-mks']}, or --context prod@ovh-mks -n ${P.TARGETS['prod@ovh-mks']}`;
const MAX_DEPTH = 6;
const SECRET_REF = /\$\{?(env:)?[A-Za-z0-9_]*(TOKEN|PASSWORD|PASSWD|SECRET|API_KEY|ACCESS_KEY)|%[A-Za-z0-9_]*(TOKEN|PASSWORD|PASSWD|SECRET|API_KEY|ACCESS_KEY)[A-Za-z0-9_]*%/i;
const GUARDRAIL_TEXT = /(\.claude[\\/]|\.githooks|(^|[^\w.-])tools[\\/]|INVARIANTS\.md|CLAUDE\.md)/i;

const PREFIX_WRAPPERS = new Set(['sudo', 'nice', 'nohup', 'time', 'stdbuf', 'command', 'builtin', 'exec',
  'noglob', 'npx', 'xargs', 'env', 'timeout', 'call']);
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh']);
const READERS = new Set(['cat', 'tac', 'less', 'more', 'head', 'tail', 'type', 'get-content', 'gc',
  'select-string', 'sls', 'grep', 'egrep', 'rg', 'findstr', 'bat', 'nl', 'od', 'xxd', 'hexdump', 'strings',
  'base64', 'awk', 'sed', 'cut', 'sort', 'uniq', 'jq', 'yq', 'format-hex', 'fhx']);
const ECHOERS = new Set(['echo', 'printf', 'write-output', 'write', 'write-host', 'out-host', 'out-string']);
const WRITERS = new Set(['rm', 'rmdir', 'mv', 'cp', 'tee', 'touch', 'chmod', 'chown', 'truncate', 'ln', 'mkdir',
  'install', 'dd', 'set-content', 'sc', 'add-content', 'ac', 'out-file', 'new-item', 'ni', 'md', 'remove-item',
  'ri', 'del', 'erase', 'rd', 'copy-item', 'cpi', 'copy', 'move-item', 'mi', 'move', 'rename-item', 'rni', 'ren',
  'clear-content', 'clc', 'set-item', 'si']);
const KUBECTL_VALUE_FLAGS = new Set(['--kubeconfig', '--cluster', '--user', '-s', '--server', '--token', '--as',
  '--as-group', '--request-timeout', '-v', '--v', '--cache-dir', '-f', '--filename', '-l', '--selector', '-c',
  '--container', '--field-selector', '--image', '--type', '-p', '--patch', '--patch-file', '--replicas', '--for',
  '--timeout', '-k', '--kustomize', '--from-file', '--from-literal', '--from-env-file', '--port',
  '--target-port', '--sort-by', '--template', '-L', '--label-columns']);
const HELM_VALUE_FLAGS = new Set(['--kubeconfig', '-f', '--values', '--set', '--set-string', '--set-file',
  '--set-json', '--version', '--repo', '--timeout', '--description', '--post-renderer', '--registry-config',
  '--repository-config', '--repository-cache', '--burst-limit', '--qps', '--kube-apiserver', '--kube-as-user',
  '--kube-as-group', '--kube-ca-file', '--kube-token', '--kube-tls-server-name', '--max', '--filter', '-l',
  '--selector', '--revision']);

const prog = (w) => path.posix.basename(String(w).replace(/\\/g, '/')).toLowerCase().replace(/\.(exe|cmd|bat)$/, '');
const isFlag = (w) => /^-/.test(w);
const short = (s) => (s.length > 300 ? `${s.slice(0, 300)}...` : s);

// ---------------------------------------------------------------- parsing

/** Segments split on && || ; | & and newlines outside quotes; pipedOut = output goes to another command. */
function splitSegments(text) {
  const segs = [];
  let cur = '';
  let q = null;
  const push = (pipedOut) => { if (cur.trim()) segs.push({ raw: cur.trim(), pipedOut }); cur = ''; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const two = text.slice(i, i + 2);
    if (q) { cur += c; if (c === q) q = null; continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (two === '&&' || two === '||') { push(false); i++; continue; }
    if (two === '|&') { push(true); i++; continue; }
    if (c === '|') { push(true); continue; }
    if (c === ';' || c === '\n' || c === '\r') { push(false); continue; }
    if (c === '&') { if (/[<>]$/.test(cur)) { cur += c; continue; } push(false); continue; }
    cur += c;
  }
  push(false);
  return segs;
}

/** Bodies of $( ), { } and (Bash) backticks outside single quotes: analysed as commands of their own. */
function nestedBodies(text, shell) {
  const out = [];
  let q = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === q) q = null; continue; }
    if (c === "'") { q = c; continue; }
    if (c === '{' || (c === '(' && text[i - 1] === '$')) {
      const close = c === '{' ? '}' : ')';
      let depth = 0;
      let j = i;
      for (; j < text.length; j++) {
        if (text[j] === c) depth++;
        else if (text[j] === close && --depth === 0) break;
      }
      if (j < text.length) out.push(text.slice(i + 1, j));
      i = j;
    } else if (c === '`' && shell === 'Bash') {
      const j = text.indexOf('`', i + 1);
      if (j > i) { out.push(text.slice(i + 1, j)); i = j; }
    }
  }
  return out;
}

/** Words with quotes removed (a quoted string stays one word). */
function words(raw) {
  const out = [];
  let cur = '';
  let q = null;
  let has = false;
  for (const c of raw) {
    if (q) { if (c === q) q = null; else cur += c; continue; }
    if (c === '"' || c === "'") { q = c; has = true; continue; }
    if (/\s/.test(c)) { if (cur || has) out.push(cur); cur = ''; has = false; continue; }
    cur += c;
  }
  if (cur || has) out.push(cur);
  return out;
}

/** Strip wrappers (env, timeout, &, bash -c, powershell -Command, cmd /c, iex ...). */
function unwrap(input, shell) {
  let ws = input.slice();
  const nested = [];
  for (let n = 0; n < 10 && ws.length; n++) {
    while (ws.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(ws[0]) && !ws[0].startsWith('$')) ws.shift();
    if (!ws.length) break;
    if (ws[0] === '&' || ws[0] === '.') { ws.shift(); continue; }
    const p = prog(ws[0]);
    if (PREFIX_WRAPPERS.has(p)) {
      ws.shift();
      while (ws.length && (isFlag(ws[0]) || (p === 'env' && /^[A-Za-z_][A-Za-z0-9_]*=/.test(ws[0])))) ws.shift();
      if (p === 'timeout' && ws.length && /^\d/.test(ws[0])) ws.shift();
      if (!ws.length) return { ws: [p], nested, bare: true };
      continue;
    }
    if (p === 'wsl') {
      ws.shift();
      while (ws.length && isFlag(ws[0])) { const f = ws.shift(); if (/^(-d|--distribution|-u|--user|--cd)$/.test(f)) ws.shift(); }
      continue;
    }
    if (SHELLS.has(p)) {
      const i = ws.findIndex((w, k) => k > 0 && /^-[a-z]*c[a-z]*$/i.test(w));
      if (i > 0 && ws[i + 1] !== undefined) { nested.push({ text: ws[i + 1], shell: 'Bash' }); return { ws: [], nested }; }
      return { ws, nested };
    }
    if (p === 'powershell' || p === 'pwsh') {
      for (let k = 1; k < ws.length; k++) {
        const w = ws[k];
        if (/^-(e|ec|en|enc|enco|encod|encode|encoded|encodedcommand)$/i.test(w)) {
          nested.push({ text: Buffer.from(ws[k + 1] || '', 'base64').toString('utf16le'), shell: 'PowerShell' });
          return { ws: [], nested };
        }
        if (/^-(c|co|com|comm|comma|comman|command)$/i.test(w)) {
          nested.push({ text: ws.slice(k + 1).join(' '), shell: 'PowerShell' });
          return { ws: [], nested };
        }
        if (/^-(f|fi|fil|file)$/i.test(w)) return { ws: ws.slice(k + 1), nested };
        if (/^-(ex|ep|executionpolicy|w|windowstyle|v|version|psconsolefile|o|outputformat|if|inputformat|configurationname|settingsfile|workingdirectory|wd)$/i.test(w)) { k++; continue; }
        if (isFlag(w)) continue;
        if (/\.ps1$/i.test(w)) return { ws: ws.slice(k), nested };
        nested.push({ text: ws.slice(k).join(' '), shell: 'PowerShell' });
        return { ws: [], nested };
      }
      return { ws: [], nested };
    }
    if (p === 'cmd') {
      const i = ws.findIndex((w) => /^\/[ck]$/i.test(w));
      if (i > 0) nested.push({ text: ws.slice(i + 1).join(' '), shell });
      return { ws: [], nested };
    }
    if (p === 'invoke-expression' || p === 'iex') {
      nested.push({ text: ws.slice(1).filter((w) => !isFlag(w)).join(' '), shell: 'PowerShell' });
      return { ws: [], nested };
    }
    if (p === 'start-process' || p === 'saps' || p === 'start') {
      const fp = ws.findIndex((w) => /^-filepath$/i.test(w));
      const al = ws.findIndex((w) => /^-(argumentlist|args)$/i.test(w));
      const exe = fp > 0 ? ws[fp + 1] : ws.slice(1).find((w) => !isFlag(w));
      if (exe) nested.push({ text: `${exe} ${al > 0 ? ws[al + 1] || '' : ''}`, shell });
      return { ws: [], nested };
    }
    break;
  }
  return { ws, nested };
}

// ---------------------------------------------------------------- rules

function parseKube(args, valueFlags) {
  const o = { ctx: null, ns: null, all: false, out: null, pos: [], flags: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    let m;
    if (a === '--context' || a === '--kube-context') { o.ctx = args[++i]; continue; }
    if ((m = /^--(?:kube-)?context=(.*)$/.exec(a))) { o.ctx = m[1]; continue; }
    if (a === '-n' || a === '--namespace') { o.ns = args[++i]; continue; }
    if ((m = /^--namespace=(.*)$/.exec(a)) || (m = /^-n=?(.+)$/.exec(a))) { o.ns = m[1]; continue; }
    if (a === '-A' || /^--all-namespaces(=true)?$/.test(a)) { o.all = true; continue; }
    if (a === '-o' || a === '--output') { o.out = args[++i]; continue; }
    if ((m = /^--output=(.*)$/.exec(a)) || (m = /^-o=?(.+)$/.exec(a))) { o.out = m[1]; continue; }
    if (valueFlags.has(a)) { o.flags.push(a); i++; continue; }
    if (isFlag(a)) { o.flags.push(a); continue; }
    o.pos.push(a);
  }
  return o;
}

function checkTarget(o, tool, f) {
  if (o.all) return f.add('deny', 'G2', `${tool} across all namespaces (-A) is out of bounds: ${PAIRS}.`);
  if (o.ctx && !Object.prototype.hasOwnProperty.call(P.TARGETS, o.ctx)) {
    return f.add('deny', 'G2', `context "${o.ctx}" is not allowed: ${PAIRS}.`);
  }
  if (o.ns) {
    const allowed = o.ctx ? [P.TARGETS[o.ctx]] : Object.values(P.TARGETS);
    if (!allowed.includes(o.ns)) {
      f.add('deny', 'G2', `namespace "${o.ns}"${o.ctx ? ` with context ${o.ctx}` : ''} is not allowed: ${PAIRS}.`);
    }
  }
}

function checkChange(o, what, ctxFlag, seg, f) {
  if (!o.ctx) {
    return f.add('deny', 'G3', `${what} without an explicit context. Add ${ctxFlag} prod@ovh-mks or ${ctxFlag} kong@ovh-mks; without it the command goes to whatever the current context is.`);
  }
  const ns = o.ns || `${P.TARGETS[o.ctx]} (context default)`;
  f.add('ask', 'G4', `cluster change on ${o.ctx}, namespace ${ns}: ${short(seg.raw)}`);
}

function kubectl(args, seg, f) {
  const o = parseKube(args, KUBECTL_VALUE_FLAGS);
  const verb = (o.pos[0] || '').toLowerCase();
  const rest = o.pos.slice(1).map((s) => s.toLowerCase());
  if (verb === 'config' && rest[0] === 'view' && o.flags.some((x) => /^--(raw|flatten)(=true)?$/.test(x))) {
    f.add('deny', 'G6', 'kubectl config view --raw/--flatten prints the kubeconfig credentials. Plain kubectl config view (redacted) or config get-contexts is enough.');
  }
  if (verb === 'get' && o.out && /^(yaml|json|jsonpath|go-template|template|custom-columns)/i.test(o.out)
    && rest.some((r) => /(^|,)secrets?($|[/,.])/.test(r))) {
    f.add('deny', 'G6', 'prints Secret data. List names only (kubectl get secrets); scripts read a value into a variable without printing it.');
  }
  if (!P.KUBECTL_LOCAL.has(verb)) checkTarget(o, 'kubectl', f);
  const mutating = P.KUBECTL_MUTATING.has(verb)
    || (verb === 'rollout' && rest.some((r) => P.KUBECTL_ROLLOUT_MUTATING.has(r)));
  if (mutating) checkChange(o, `kubectl ${verb}`, '--context', seg, f);
}

function helm(args, seg, f) {
  const o = parseKube(args, HELM_VALUE_FLAGS);
  const verb = (o.pos[0] || '').toLowerCase();
  if (P.HELM_LOCAL.has(verb)) return;
  checkTarget(o, 'helm', f);
  if (P.HELM_MUTATING.has(verb)) checkChange(o, `helm ${verb}`, '--kube-context', seg, f);
}

function git(args, seg, f, cwd) {
  let i = 0;
  for (; i < args.length; i++) {
    const a = args[i];
    if (a === '-c' && /^core\.hookspath=/i.test(args[i + 1] || '')) f.add('deny', 'G8', 'git -c core.hooksPath=... skips the repo\'s git hooks.');
    if (/^-c.*core\.hookspath=/i.test(a) || /^--config-env=core\.hookspath/i.test(a)) f.add('deny', 'G8', 'skips the repo\'s git hooks.');
    if (['-C', '-c', '--git-dir', '--work-tree', '--namespace'].includes(a)) { i++; continue; }
    if (isFlag(a)) continue;
    break;
  }
  const sub = (args[i] || '').toLowerCase();
  const rest = args.slice(i + 1);
  const positional = rest.filter((a) => !isFlag(a));

  if (sub === 'add') {
    if (rest.some((a) => a === '--force' || /^-[a-zA-Z]*f[a-zA-Z]*$/.test(a))) {
      f.add('ask', 'G7', `git add --force gets past .gitignore, where the dump and credential patterns live: ${short(seg.raw)}`);
    }
    const dump = positional.find((a) => P.isDumpOrCredentialPath(a));
    if (dump) f.add('deny', 'G7', `"${dump}" is a dump or credential file; it never goes into git. Data reaches an app with devpanel upload.`);
  }
  if (sub === 'commit') {
    let noVerify = false;
    for (let k = 0; k < rest.length; k++) {
      const a = rest[k];
      if (/^--(message|file|reuse-message|reedit-message|template|author|date|fixup|squash|trailer|cleanup)$/.test(a)) { k++; continue; }
      if (/^--no-veri/.test(a)) noVerify = true;
      if (/^-[a-zA-Z]+$/.test(a)) {
        const chars = a.slice(1);
        for (let c = 0; c < chars.length; c++) {
          if ('mFCct'.includes(chars[c])) { if (c === chars.length - 1) k++; break; }
          if (chars[c] === 'n') noVerify = true;
        }
      }
    }
    if (noVerify) f.add('deny', 'G8', 'git commit --no-verify/-n skips the pre-commit hook that keeps dumps and secrets out of this public repo. If it is really needed, the user runs it with "!".');
  }
  if (sub === 'push') {
    const forced = rest.some((a) => /^--(force|force-with-lease|force-if-includes|mirror)(=|$)/.test(a)
      || (/^-[a-zA-Z]+$/.test(a) && a.includes('f')) || /^\+/.test(a));
    if (forced) f.add('ask', 'G9', `force push rewrites remote history: ${short(seg.raw)}`);
  }
  if (sub === 'config') {
    const k = rest.findIndex((a) => /^core\.hookspath$/i.test(a));
    if (k >= 0) {
      const read = rest.some((a) => /^--(get|get-all|get-regexp|list|show-origin)$/.test(a)) || /^(get|list)$/.test(rest[0] || '');
      const write = rest.some((a) => /^--unset(-all)?$/.test(a)) || /^(set|unset)$/.test(rest[0] || '')
        || (rest[k + 1] !== undefined && !isFlag(rest[k + 1]));
      if (write && !read) f.add('ask', 'G8', `changes which git hooks run (core.hooksPath): ${short(seg.raw)}`);
    }
  }
  const wipe = (sub === 'reset' && rest.includes('--hard'))
    || (sub === 'clean' && rest.some((a) => a === '--force' || /^-[a-zA-Z]*f/.test(a)))
    || (sub === 'stash' && !/^(list|show)$/.test(rest[0] || ''))
    || (sub === 'checkout' && (positional.some((a) => a === '.' || a === ':/') || rest.some((a) => a === '-f' || a === '--force')))
    || (sub === 'restore' && positional.some((a) => a === '.' || a === ':/')
      && !(rest.some((a) => a === '--staged' || a === '-S') && !rest.some((a) => a === '--worktree' || a === '-W')));
  if (wipe) f.add('ask', 'G10', `discards uncommitted changes, the harness files included: ${short(seg.raw)}`);
  if (['checkout', 'restore', 'rm', 'mv', 'update-index'].includes(sub)) {
    const hit = positional.find((a) => P.isGuardrailPath(a, cwd));
    if (hit) f.add('ask', 'G10', `git ${sub} on a guardrail file (${hit}): ${short(seg.raw)}`);
  }
}

function devpanel(args, seg, f) {
  const sub = (args.find((a) => !isFlag(a)) || '').toLowerCase();
  if (sub === 'exec') {
    f.add('deny', 'G1', 'devpanel exec returns 404 ("Cannot POST .../sessions"): the endpoint does not exist yet (F1). Data reaches an app with devpanel upload (the app must be running); one simple command goes through the console Command webhook (F5).');
  }
  if (sub === 'upload') f.add('ask', 'G11', `devpanel upload replaces data on a running DevPanel app: ${short(seg.raw)}`);
}

function printsSecret(ws, seg, f, bare) {
  const p = prog(ws[0]);
  const args = ws.slice(1);
  if (READERS.has(p) && !(p === 'sed' && args.some((a) => /^-i/.test(a)))) {
    const cred = args.find((a) => !isFlag(a) && P.isCredentialFile(a));
    if (cred) f.add('deny', 'G6', `${cred} holds credentials; its contents must not reach the transcript. Tools that need it read it themselves.`);
  }
  if (!seg.pipedOut && ((ECHOERS.has(p) && args.some((a) => SECRET_REF.test(a))) || (ws.length === 1 && /^\$/.test(ws[0]) && SECRET_REF.test(ws[0])))) {
    f.add('deny', 'G6', 'prints a secret-named variable. Pass it to the command that needs it instead of printing it.');
  }
  const envDump = (p === 'env' && bare) || (p === 'printenv' && (!args.length || args.some((a) => P.SECRET_NAME_RE.test(a))))
    || (p === 'set' && !args.length)
    || (['get-childitem', 'gci', 'dir', 'ls', 'get-item', 'gi'].includes(p)
      && args.some((a) => /^env:[\\/*]?$/i.test(a) || (/^env:/i.test(a) && P.SECRET_NAME_RE.test(a))));
  if (envDump) f.add('deny', 'G6', 'prints environment variables, which hold tokens here. Read one non-secret variable by name instead.');
}

function writesGuardrail(ws, seg, f, cwd) {
  const p = prog(ws[0]);
  const args = ws.slice(1);
  const hit = args.find((a) => !isFlag(a) && P.isGuardrailPath(a, cwd));
  if (hit && (WRITERS.has(p) || (p === 'sed' && args.some((a) => /^-i/.test(a))))) {
    return f.add('ask', 'G10', `writes a guardrail file (${hit}): ${short(seg.raw)}`);
  }
  const re = /(?:^|[^<>&\d*-])(?:\d|\*)?>>?(?!&)\s*("[^"]*"|'[^']*'|[^\s;|&<>]+)/g;
  let m;
  while ((m = re.exec(seg.raw))) {
    const target = m[1].replace(/^["']|["']$/g, '');
    if (P.isGuardrailPath(target, cwd)) return f.add('ask', 'G10', `redirects output into a guardrail file (${target}): ${short(seg.raw)}`);
  }
  if (['node', 'python', 'python3', 'py'].includes(p)) {
    const i = args.findIndex((a) => /^(-e|--eval|-p|--print|-c)$/.test(a));
    const code = i >= 0 ? args[i + 1] || '' : '';
    if (GUARDRAIL_TEXT.test(code) && /(write|append|unlink|rmSync|rmdir|rename|copyFile|truncate|mkdir|open\([^)]*['"][wa+]|remove|shutil)/i.test(code)) {
      f.add('ask', 'G10', `inline script that writes a guardrail file: ${short(seg.raw)}`);
    }
  }
}

function analyseText(text, shell, f, cwd, depth) {
  if (depth > MAX_DEPTH) return;
  const t = shell === 'PowerShell' ? text.replace(/`\r?\n/g, ' ') : text.replace(/\\\r?\n/g, ' ');
  if (/GetEnvironmentVariable\(\s*['"]?[A-Za-z0-9_]*(TOKEN|PASSWORD|PASSWD|SECRET|API_KEY|ACCESS_KEY)/i.test(t)) {
    f.add('deny', 'G6', 'reads a secret-named environment variable into the output.');
  }
  for (const body of nestedBodies(t, shell)) analyseText(body, shell, f, cwd, depth + 1);
  for (const seg of splitSegments(t)) {
    const u = unwrap(words(seg.raw), shell);
    for (const n of u.nested) analyseText(n.text, n.shell || shell, f, cwd, depth + 1);
    if (!u.ws.length) continue;
    const ws = u.ws;
    const p = prog(ws[0]);
    const script = P.clusterScriptFor(ws[0]) || (SHELLS.has(p) ? P.clusterScriptFor(ws.slice(1).find((w) => !isFlag(w)) || '') : null);
    if (script) f.add('ask', 'G5', `runs ${script.rel}, which ${script.what}: ${short(seg.raw)}`);
    if (p === 'kubectl') kubectl(ws.slice(1), seg, f);
    if (p === 'helm') helm(ws.slice(1), seg, f);
    if (p === 'git') git(ws.slice(1), seg, f, cwd);
    if (p === 'devpanel') devpanel(ws.slice(1), seg, f);
    if (p === 'ddev' && ws[1] === 'devpanel-push' && ws.some((w) => w === '--data' || w === '--replace')) {
      f.add('ask', 'G11', `uploads this site's data to a running DevPanel app and imports it there: ${short(seg.raw)}`);
    }
    if (p === 'curl' && ws.some((w) => /console\.devpanel\.com\/webhooks\//i.test(w))) {
      f.add('ask', 'G11', `calls the DevPanel console webhook, which runs a command on an app: ${short(seg.raw)}`);
    }
    printsSecret(ws, seg, f, u.bare);
    writesGuardrail(ws, seg, f, cwd);
  }
}

function analyseFileEdit(input, f, cwd) {
  const file = input.file_path || input.notebook_path || '';
  const texts = [input.content, input.new_string, input.new_source,
    ...(Array.isArray(input.edits) ? input.edits.map((e) => e && e.new_string) : [])].filter((s) => typeof s === 'string');
  for (const t of texts) {
    const id = P.findSecret(t);
    if (id) { f.add('deny', 'G12', `the new text contains a secret (${id}). Secrets go into a Kubernetes Secret or a git-excluded local file, never into ${path.basename(file) || 'a file'}.`); break; }
  }
  if (file && P.isGuardrailPath(file, cwd)) f.add('ask', 'G13', `edits a guardrail file (${file}); harness changes need the user's OK.`);
}

function decide(payload) {
  const findings = [];
  const f = { add: (decision, rule, reason) => { findings.push({ decision, rule, reason }); } };
  const input = payload.tool_input || {};
  const cwd = payload.cwd || process.cwd();
  if (payload.tool_name === 'Bash' || payload.tool_name === 'PowerShell') {
    analyseText(String(input.command || ''), payload.tool_name, f, cwd, 0);
  } else if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(payload.tool_name)) {
    analyseFileEdit(input, f, cwd);
  }
  const pick = (d) => [...new Map(findings.filter((x) => x.decision === d).map((x) => [`${x.rule}${x.reason}`, x])).values()];
  const denies = pick('deny');
  if (denies.length) return { decision: 'deny', findings: denies };
  const asks = pick('ask');
  if (asks.length) return { decision: 'ask', findings: asks };
  return { decision: 'pass', findings: [] };
}

const describe = (x) => `${x.rule} (INVARIANTS ${RULE_TO_INVARIANT[x.rule]}): ${x.reason}`;

function main() {
  let result;
  try {
    result = decide(JSON.parse(fs.readFileSync(0, 'utf8').replace(/^﻿/, '')));
  } catch (err) {
    result = { decision: 'ask', findings: [{ rule: 'G0', reason: `guard.js could not check this call (${err.message}); approve only if you checked it yourself.` }] };
  }
  if (result.decision === 'deny') {
    fs.writeSync(2, `Blocked by guard.js ${result.findings.map(describe).join(' | ')}\n`);
    process.exit(2);
  }
  if (result.decision === 'ask') {
    fs.writeSync(1, JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask',
      permissionDecisionReason: `guard.js ${result.findings.map(describe).join(' | ')}` } }));
  }
  process.exit(0);
}

if (require.main === module) main();
module.exports = { decide, RULE_TO_INVARIANT };
