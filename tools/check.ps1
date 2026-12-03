<#
  tools/check.ps1 - the one verify entry point (INVARIANTS I11), used by /verify:
    powershell -NoProfile -ExecutionPolicy Bypass -File tools/check.ps1 [-Root <dir>] [-SkipSelfTests]
  1. tools present: node, helm, git (Git Bash is located in step 3)
  2. tests: node --test "tools/tests/*.test.js" "part*/tests/*.test.js"  (skipped with -SkipSelfTests)
  3. project checks: node tools/lib/checks.js --root <Root>  (P1 bash scripts, P2 Part 3 values, P3 own chart)
  4. git hooks active: core.hooksPath is .githooks           (only when Root is the repo)
  It never runs part*/test-*.ps1: those change the cluster and need the user's OK.
  Keep this file ASCII: Windows PowerShell 5.1 reads BOM-less UTF-8 as ANSI.
#>
param(
  [string]$Root,
  [switch]$SkipSelfTests
)
$ErrorActionPreference = 'Continue'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if (-not $Root) { $Root = $repo }
$Root = (Resolve-Path $Root).Path
$script:failed = 0

function Report([bool]$ok, [string]$what, [string]$fix) {
  if ($ok) { "PASS $what" } else { $script:failed++; "FAIL $what -> $fix" }
}

# 1. tools
foreach ($t in @(
    @{ n = 'node'; fix = 'install Node.js 18 or later (node --test)' },
    @{ n = 'helm'; fix = 'install Helm 3.8 or later (OCI charts)' },
    @{ n = 'git'; fix = 'install Git for Windows (it also provides Git Bash)' })) {
  Report ([bool](Get-Command $t.n -ErrorAction SilentlyContinue)) "tool $($t.n)" $t.fix
}
if ($script:failed) { "check.ps1: $($script:failed) check(s) failed"; exit 1 }

# 2. harness tests
if (-not $SkipSelfTests) {
  Push-Location $repo
  $out = & node --test --test-reporter=tap "tools/tests/*.test.js" "part*/tests/*.test.js" 2>&1 | ForEach-Object { "$_" }
  $code = $LASTEXITCODE
  Pop-Location
  $sum = ($out | Where-Object { $_ -match '^# (tests|pass|fail|skipped) ' } | ForEach-Object { $_.Substring(2) }) -join ', '
  if ($code -ne 0) { $out | Where-Object { $_ -match '^\s*not ok ' } | ForEach-Object { '  ' + $_.Trim() } }
  Report ($code -eq 0) "harness tests ($sum)" 'run: node --test "tools/tests/*.test.js" and fix the "not ok" tests'
}

# 3. project checks
$lines = & node (Join-Path $repo 'tools/lib/checks.js') --root $Root 2>&1 | ForEach-Object { "$_" }
$code = $LASTEXITCODE
$lines
$fails = @($lines | Where-Object { $_ -like 'FAIL *' }).Count
$script:failed += $fails
if ($code -ne 0 -and $fails -eq 0) {
  Report $false 'project checks' 'checks.js stopped without a FAIL line: run node tools/lib/checks.js and read the error'
}

# 4. git hooks
if ($Root -eq $repo) {
  $hp = & git -C $repo config --get core.hooksPath
  Report ($hp -eq '.githooks') 'git hooks active (core.hooksPath=.githooks)' 'run once per clone: git config core.hooksPath .githooks'
}

''
if ($script:failed) { "check.ps1: $($script:failed) check(s) failed"; exit 1 }
'check.ps1: all checks passed'
exit 0
