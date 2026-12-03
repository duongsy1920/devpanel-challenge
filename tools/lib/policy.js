'use strict';
/**
 * Single source of truth for the harness. guard.js, post-edit.js, .githooks/pre-commit.js and
 * tools/check.ps1 (through checks.js) all read these values, so they cannot disagree.
 * IDs (I1, G4, PC1, F6 ...) refer to INVARIANTS.md. Path comparisons are case-insensitive on Windows.
 */
const path = require('path');
const os = require('os');

const PROJECT_DIR = path.resolve(__dirname, '..', '..');
const WIN = process.platform === 'win32';

// I5 / F6: the only contexts, each with its namespace (kubectl config get-contexts, 2026-12-01).
const TARGETS = Object.freeze({
  'kong@ovh-mks': 'ingress-kong',
  'prod@ovh-mks': 'prod-2baf2cdd-9762-4a98-82e7-825cfcaf9bfa',
});

// I3: verbs that change the cluster or run code in it. Dry-runs are not exempt (D5).
const KUBECTL_MUTATING = new Set(['apply', 'create', 'delete', 'patch', 'scale', 'replace', 'edit', 'set',
  'label', 'annotate', 'run', 'expose', 'autoscale', 'exec', 'cp', 'debug', 'attach', 'drain', 'cordon',
  'uncordon', 'taint']);
const KUBECTL_ROLLOUT_MUTATING = new Set(['restart', 'undo', 'pause', 'resume']);
const KUBECTL_LOCAL = new Set(['kustomize', 'completion', 'plugin', 'version', 'help', 'options']);
const HELM_MUTATING = new Set(['install', 'upgrade', 'rollback', 'uninstall', 'delete', 'del', 'un', 'test']);
const HELM_LOCAL = new Set(['template', 'lint', 'pull', 'fetch', 'show', 'inspect', 'repo', 'package',
  'dependency', 'dep', 'create', 'search', 'plugin', 'version', 'completion', 'env', 'verify', 'push',
  'registry', 'help']);

// I1: dumps and credential files never enter git.
const DUMP_PATH_RES = [/\.sql$/i, /\.sql\.[a-z0-9]+$/i, /\.tgz$/i, /\.tar$/i, /\.tar\.[a-z0-9]+$/i, /\.dump$/i,
  /(^|\/)\.devpanel\/dumps(\/|$)/i, /(^|\/)[^/]*\.env$/i, /(^|\/)kubeconfig[^/]*$/i,
  /(^|\/)\.devpanel\/(cmd-token\.txt|credentials\.json)$/i];
const SIZE_LIMIT_BYTES = 2 * 1024 * 1024;
const slash = (p) => String(p).replace(/\\/g, '/');
const isDumpOrCredentialPath = (p) => DUMP_PATH_RES.some((re) => re.test(slash(p)));

// I2: secrets never enter the repo or the transcript. Checked against today's tree: no false hits.
const SECRET_PATTERNS = Object.freeze([
  { id: 'pem-private-key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { id: 'kubeconfig-credential', re: /(client-key-data|client-certificate-data):\s*\S{20,}/ },
  { id: 'kube-token', re: /^\s*token:\s*[A-Za-z0-9._-]{20,}/m },
  { id: 'jwt', re: /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\./ },
  { id: 'anthropic-key', re: /sk-ant-[A-Za-z0-9_-]{20,}/ },
  { id: 'github-token', re: /(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})/ },
  // A literal value of 12+ characters assigned to an UPPER_CASE secret name; $VAR, ${...}, <...> are fine.
  { id: 'secret-assignment', re: /\b[A-Z][A-Z0-9_]*(PASSWORD|SECRET|TOKEN|API_KEY|ACCESS_KEY)\b\s*[:=]\s*['"]?(?![$<{%(])[^\s'"]{12,}/ },
]);
const findSecret = (text) => (SECRET_PATTERNS.find((p) => p.re.test(String(text))) || {}).id || null;
const SECRET_NAME_RE = /(TOKEN|PASSWORD|PASSWD|SECRET|API_KEY|ACCESS_KEY)/i;
// ~/.devpanel holds the CLI login (credentials.json) and the Command Access Token (cmd-token.txt).
const CREDENTIAL_FILE_RES = [/(^|\/)\.kube\/config$/i, /(^|\/)kubeconfig[^/]*$/i, /(^|\/)[^/]*\.env$/i,
  /(^|\/)\.devpanel\/(cmd-token\.txt|credentials\.json)$/i];
const isCredentialFile = (p) => CREDENTIAL_FILE_RES.some((re) => re.test(slash(p)));

// I6: files that make up the harness itself; changing them needs the user's OK.
const GUARDRAIL_DIRS = ['.claude', '.githooks', 'tools'];
const GUARDRAIL_FILES = ['invariants.md', 'claude.md'];
const USER_GUARDRAIL_FILES = ['settings.json', 'settings.local.json']; // in ~/.claude

/** Absolute, forward-slash, lowercase-on-Windows form of a path as typed in a command or tool call. */
function normPath(p, cwd = process.cwd()) {
  const home = os.homedir();
  let s = String(p).trim()
    .replace(/^~(?=$|[\\/])/, home)
    .replace(/^\$\{?HOME\}?(?=$|[\\/])/i, home)
    .replace(/^\$env:(USERPROFILE|HOME)(?=$|[\\/])/i, home)
    .replace(/^%USERPROFILE%(?=$|[\\/])/i, home);
  s = slash(s);
  const drive = /^\/([a-zA-Z])(\/|$)/.exec(s); // Git Bash: /c/Users/... is C:/Users/...
  if (WIN && drive) s = `${drive[1]}:/${s.slice(3)}`;
  s = slash(path.resolve(cwd, s)).replace(/\/+$/, '');
  return WIN ? s.toLowerCase() : s;
}

function isGuardrailPath(p, cwd) {
  const n = normPath(p, cwd);
  const homeClaude = normPath(path.join(os.homedir(), '.claude'));
  if (USER_GUARDRAIL_FILES.some((f) => n === `${homeClaude}/${f}`)) return true;
  const root = normPath(PROJECT_DIR);
  if (!n.startsWith(`${root}/`)) return false;
  const rel = n.slice(root.length + 1).toLowerCase();
  return GUARDRAIL_DIRS.includes(rel.split('/')[0]) || GUARDRAIL_FILES.includes(rel);
}

// G5: part scripts that change the cluster when run. policy.test.js fails on any unclassified
// script that calls kubectl or helm.
const CLUSTER_SCRIPTS = Object.freeze({
  'part2-kong-error-page/test-error-page.ps1': 'scales the test site to 0 replicas and back (kubectl scale)',
  'part3-hindsight-ovh/create-secrets.ps1': 'creates or updates the Secret of a release, hindsight-secrets by default (kubectl apply)',
  'part3-hindsight-ovh/restore-backup.ps1': 'stops the api of a release, replaces its database from a backup dump and starts it again (K scale, K apply)',
  'part3-hindsight-ovh/test-hindsight.ps1': 'deletes the PostgreSQL pod and runs a probe pod (K delete, K run)',
});
const READONLY_SCRIPTS = Object.freeze({});
const unclassifiedScripts = (rels) => rels.filter((r) => !(r in CLUSTER_SCRIPTS) && !(r in READONLY_SCRIPTS));
const MUTATING_WORDS = [...new Set([...KUBECTL_MUTATING, ...KUBECTL_ROLLOUT_MUTATING, ...HELM_MUTATING])];
const mutatingWordIn = (text) => MUTATING_WORDS.find((w) => new RegExp(`\\b${w}\\b`).test(text)) || null;

/** The cluster-changing script a command token points at, matched by file name, or null. */
function clusterScriptFor(token) {
  const n = slash(token).toLowerCase();
  for (const [rel, what] of Object.entries(CLUSTER_SCRIPTS)) {
    const base = rel.split('/').pop().toLowerCase();
    if (n === base || n.endsWith(`/${base}`)) return { rel, what };
  }
  return null;
}

// I10: the first Part 3 delivery, release "hindsight", is values-ovh.yaml on the upstream chart; F8: no values schema.
const HINDSIGHT_CHART = Object.freeze({
  ref: 'oci://ghcr.io/vectorize-io/charts/hindsight',
  version: '1.3.0',
  release: 'hindsight',
  valuesRe: /(^|\/)part3-hindsight-ovh\/values-ovh\.ya?ml$/i,
});
// I10 (P3): Part 3's own chart, release "hindsight2". Checked with each ci/*-values.yaml and with these
// install values kept outside the chart; every render must pass R1-R7 (I14, I16, I19, I21).
const OWN_CHART = Object.freeze({
  dir: 'part3-hindsight-ovh/chart/hindsight',
  release: 'hindsight2',
  values: Object.freeze(['part3-hindsight-ovh/values-hindsight2.yaml']),
});
const CACHE_DIR = path.join(PROJECT_DIR, '.cache', 'charts');

module.exports = {
  PROJECT_DIR, TARGETS, KUBECTL_MUTATING, KUBECTL_ROLLOUT_MUTATING, KUBECTL_LOCAL, HELM_MUTATING, HELM_LOCAL,
  SIZE_LIMIT_BYTES, isDumpOrCredentialPath, SECRET_PATTERNS, findSecret, SECRET_NAME_RE, isCredentialFile,
  normPath, isGuardrailPath, CLUSTER_SCRIPTS, READONLY_SCRIPTS, unclassifiedScripts, mutatingWordIn,
  clusterScriptFor, HINDSIGHT_CHART, OWN_CHART, CACHE_DIR,
};
