'use strict';
/**
 * Checks on rendered manifests of our own charts, line-based (no YAML library is installed here):
 *   R1-R4 (I16) secrets reach containers only through env[].valueFrom.secretKeyRef
 *   R5    (I19) every pod spec sets enableServiceLinks: false
 *   R6    (I21) every pod spec meets Pod Security "restricted"
 *   R7    (I14) the hindsight-api container has a startupProbe of at least 600 s
 * Used by checks.js (P3, --render); proven by tests/chart.test.js and the fixtures in tests/fixtures/render
 * and tests/fixtures/podsec. Ported unchanged from the first harness of the Part 3 rework.
 */

// ---- Pod security check on rendered manifests (our own charts). Line-based like checkRendered.
// R6 (I21): every object holding a pod spec meets Pod Security "restricted". Counted per document:
// each container has exactly one `image:` line, so the document needs at least that many
// `allowPrivilegeEscalation: false`, `runAsNonRoot: true` and `drop: [ALL]`, one seccompProfile
// RuntimeDefault/Localhost, and no `privileged: true` or `runAsUser: 0`.
// R7 (I14): a document running the hindsight-api image has a startupProbe that waits at least
// 10 minutes (periodSeconds x failureThreshold >= 600).
function checkPodSecurity(text) {
  const lines = String(text).split(/\r?\n/); const errs = [];
  let source = '';
  const sources = lines.map((l) => { const m = l.match(/^# Source: (.+)$/); if (m) source = m[1]; else if (/^---/.test(l)) source = ''; return source; });
  const at = (n) => `${sources[n] || 'rendered output'} line ${n + 1}`;
  const count = (doc, re) => doc.filter((d) => re.test(d.l)).length;
  const docs = []; let cur = [];
  lines.forEach((l, n) => { if (/^---/.test(l)) { docs.push(cur); cur = []; } else cur.push({ l, n }); });
  docs.push(cur);
  for (const doc of docs) {
    const kindLine = doc.find((d) => /^kind:\s*["']?\w+["']?\s*$/.test(d.l));
    const kind = kindLine ? kindLine.l.replace(/^kind:\s*["']?(\w+)["']?\s*$/, '$1') : '';
    if (!POD_KINDS.has(kind)) continue;
    const where = at(kindLine.n);
    const FIX = 'Fix: set it in the container securityContext (INVARIANTS I21)';
    const images = count(doc, /^\s*-?\s*image:\s*\S/);
    const need = [
      ['allowPrivilegeEscalation: false', /^\s*allowPrivilegeEscalation:\s*false\s*$/],
      ['runAsNonRoot: true', /^\s*runAsNonRoot:\s*true\s*$/],
      ['capabilities.drop: [ALL]', /^\s*-\s*["']?ALL["']?\s*$|^\s*drop:\s*\[\s*["']?ALL["']?\s*\]\s*$/],
    ];
    for (const [name, re] of need) {
      const have = count(doc, re);
      if (have < images) errs.push(`R6 ${where}: ${kind} has ${images} container(s) but ${have} "${name}". ${FIX}`);
    }
    const seccomp = doc.some((d, i) => /^\s*seccompProfile:\s*$/.test(d.l) && doc.slice(i + 1, i + 3).some((x) => /^\s*type:\s*["']?(RuntimeDefault|Localhost)["']?\s*$/.test(x.l)));
    if (!seccomp) errs.push(`R6 ${where}: ${kind} without seccompProfile RuntimeDefault. Fix: set securityContext.seccompProfile.type: RuntimeDefault in the pod spec (INVARIANTS I21)`);
    for (const d of doc) {
      if (/^\s*privileged:\s*true\s*$/.test(d.l)) errs.push(`R6 ${at(d.n)}: privileged container. Fix: remove privileged: true (INVARIANTS I21)`);
      if (/^\s*runAsUser:\s*0\s*$/.test(d.l)) errs.push(`R6 ${at(d.n)}: runAsUser: 0 runs as root. Fix: use the image's non-root uid (INVARIANTS I21)`);
    }
    if (doc.some((d) => /^\s*-?\s*image:.*hindsight-api/.test(d.l))) {
      const i = doc.findIndex((d) => /^\s*startupProbe:\s*$/.test(d.l));
      const FIX7 = 'Fix: startupProbe on /health/live with periodSeconds x failureThreshold >= 600, or liveness kills the api during a slow first start (INVARIANTS I14)';
      if (i < 0) errs.push(`R7 ${where}: the hindsight-api container has no startupProbe. ${FIX7}`);
      else {
        const block = blockAfter(doc.map((d) => d.l), i).map((b) => b.l);
        const num = (key, dflt) => { const m = block.map((b) => b.match(new RegExp(`^\\s*${key}:\\s*(\\d+)\\s*$`))).find(Boolean); return m ? Number(m[1]) : dflt; };
        const total = num('periodSeconds', 10) * num('failureThreshold', 3);
        if (total < 600) errs.push(`R7 ${at(doc[i].n)}: startupProbe waits ${total}s. ${FIX7}`);
      }
    }
  }
  return errs;
}

// ---- Render check. I16 (R1-R4): secrets reach containers only through env[].valueFrom.secretKeyRef.
// I19 (R5): every pod spec sets enableServiceLinks: false. ----
// Reads `helm template` output line by line (no YAML library is installed here). It understands
// block-style YAML as helm renders it, with list items indented under their key or at the same
// indent. Flow style (`env: [{...}]`) is not parsed: R1 and R4 still apply to it.
const SECRET_ENV = /(PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|PRIVATE_KEY)$/i;
const URL_CREDS = /:\/\/[^\s/:@'"]+:([^\s@'"]+)@/;
const indentOf = (l) => l.length - l.trimStart().length;
const isDash = (l) => /^\s*- /.test(l) || /^\s*-$/.test(l);

// Lines that form the value of the key on lines[i]: deeper lines, or list items at the same indent.
function blockAfter(lines, i) {
  const ind = indentOf(lines[i]); const block = [];
  for (let j = i + 1; j < lines.length; j++) {
    const l = lines[j];
    if (!l.trim() || l.trim().startsWith('#')) continue;
    if (/^---/.test(l)) break;
    const k = indentOf(l);
    if (k > ind || (k === ind && isDash(l))) block.push({ l, n: j }); else break;
  }
  return block;
}
// Split a list block into items; each item maps its own keys (indent dash+2) to { value, n }.
function listItems(block) {
  const dashes = block.filter((b) => isDash(b.l)).map((b) => indentOf(b.l));
  if (!dashes.length) return [];
  const d = Math.min(...dashes); const items = [];
  for (const b of block) {
    if (indentOf(b.l) === d && isDash(b.l)) items.push({ keys: {}, text: [], n: b.n });
    const item = items[items.length - 1]; if (!item) continue;
    item.text.push(b.l);
    const own = indentOf(b.l) === d ? b.l.replace(/^(\s*)- /, '$1  ') : b.l;
    const m = own.match(/^(\s*)([\w.-]+):\s*(.*)$/);
    if (m && m[1].length === d + 2) item.keys[m[2]] = { value: m[3].replace(/^["']|["']$/g, ''), n: b.n };
  }
  return items;
}

function checkRendered(text) {
  const lines = String(text).split(/\r?\n/); const errs = [];
  let source = '';
  const sources = lines.map((l) => { const m = l.match(/^# Source: (.+)$/); if (m) source = m[1]; else if (/^---/.test(l)) source = ''; return source; });
  const at = (n) => `${sources[n] || 'rendered output'} line ${n + 1}`;
  const FIX = 'Fix: read it with env[].valueFrom.secretKeyRef from an existing Secret (INVARIANTS I16)';
  lines.forEach((l, i) => {
    // R1: the chart creates a Secret, so a secret value went through values.yaml.
    if (/^kind:\s*["']?Secret["']?\s*$/.test(l)) errs.push(`R1 ${at(i)}: chart renders a kind: Secret. Fix: reference an existing Secret instead of creating one from values (INVARIANTS I16)`);
    // R3: envFrom of a whole Secret gives every key to the container, needed or not.
    if (/^\s*-?\s*envFrom:\s*$/.test(l)) {
      for (const it of listItems(blockAfter(lines, i))) {
        if (it.keys.secretRef) errs.push(`R3 ${at(it.keys.secretRef.n)}: envFrom secretRef loads a whole Secret. Fix: one env entry per key the container needs, with valueFrom.secretKeyRef (INVARIANTS I16)`);
      }
    }
    // R2: a secret-named env var set to a literal, or read from anything but a Secret.
    if (/^\s*-?\s*env:\s*$/.test(l)) {
      for (const it of listItems(blockAfter(lines, i))) {
        const name = it.keys.name && it.keys.name.value;
        if (!name || !SECRET_ENV.test(name)) continue;
        if (it.keys.value) errs.push(`R2 ${at(it.keys.value.n)}: env ${name} has a literal value. ${FIX}`);
        else if (!it.keys.valueFrom || !it.text.some((t) => /^\s*secretKeyRef:\s*$/.test(t))) errs.push(`R2 ${at(it.n)}: env ${name} is not read from a Secret. ${FIX}`);
      }
    }
    // R4: a password written into a URL; only a $(VAR) reference to a secretKeyRef env var is allowed.
    const u = l.match(URL_CREDS);
    if (u && !/^\$\([A-Za-z_][A-Za-z0-9_]*\)$/.test(u[1])) errs.push(`R4 ${at(i)}: URL with an inline password. Fix: use $(POSTGRES_PASSWORD) from a secretKeyRef env var defined before it (INVARIANTS I16)`);
  });
  // R5 (I19): every object that holds a pod spec sets enableServiceLinks: false. Each of these
  // kinds holds exactly one pod spec, so one such line per document is required.
  let kindAt = -1; let kind = ''; let links = false;
  const endDoc = () => {
    if (POD_KINDS.has(kind) && !links) errs.push(`R5 ${at(kindAt)}: ${kind} without enableServiceLinks: false in its pod spec. Fix: set it in the pod spec, or the Services of the namespace inject <SERVICE>_* variables into the pod (INVARIANTS I19)`);
    kindAt = -1; kind = ''; links = false;
  };
  lines.forEach((l, i) => {
    if (/^---/.test(l)) return endDoc();
    const k = l.match(/^kind:\s*["']?(\w+)["']?\s*$/);
    if (k) { kind = k[1]; kindAt = i; }
    if (/^\s*enableServiceLinks:\s*false\s*$/.test(l)) links = true;
  });
  endDoc();
  return errs;
}
const POD_KINDS = new Set(['Pod', 'Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet', 'Job', 'CronJob']);


module.exports = { checkRendered, checkPodSecurity };
