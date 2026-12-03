<#
.SYNOPSIS
  Restores the in-cluster PostgreSQL of a Hindsight release from a dump made by the chart's backup
  CronJob (postgresql.backup.enabled). REPLACES the current database.

.DESCRIPTION
  1. stops the api (scale to 0), so nothing writes during the restore
  2. runs a one-off pod that mounts the backup volume, drops and recreates the database, and loads
     the dump with pg_restore
  3. starts the api again and waits until it is ready
  The pod carries the release's "backup" label, the only one besides the api that the database's
  NetworkPolicy lets in. The database password comes from the release's Secret by secretKeyRef.

.EXAMPLE
  .\restore-backup.ps1 -Release hindsight2                       # latest dump, asks to confirm
  .\restore-backup.ps1 -Release hindsight2 -Dump hindsight-20261201T133507Z.dump
#>
param(
  [string]$Context   = 'prod@ovh-mks',
  [string]$Namespace = 'prod-2baf2cdd-9762-4a98-82e7-825cfcaf9bfa',
  [Parameter(Mandatory)][string]$Release,
  # File name inside the backup volume; empty = the newest dump.
  [string]$Dump = '',
  # Skip the confirmation prompt.
  [switch]$Yes
)
# kubectl writes harmless warnings to stderr; under 'Stop' Windows PowerShell 5.1 would abort on them.
$ErrorActionPreference = 'Continue'
if ($Dump -and $Dump -notmatch '^[\w.-]+\.dump$') { throw "Dump must be a file name like <database>-<timestamp>.dump, not a path." }

function K { kubectl --context $Context -n $Namespace @args 2>$null }

$sts = K get statefulset "$Release-pg" -o json | ConvertFrom-Json
if (-not $sts) { throw "StatefulSet $Release-pg not found in $Namespace (context $Context)." }
if (-not (K get pvc "$Release-pg-backup" -o name)) { throw "PVC $Release-pg-backup not found: the release has no backups (postgresql.backup.enabled)." }
$c      = $sts.spec.template.spec.containers[0]
$env    = @{}; foreach ($e in $c.env) { $env[$e.name] = $e }
$db     = $env['POSTGRES_DB'].value
$user   = $env['POSTGRES_USER'].value
$secret = $env['POSTGRES_PASSWORD'].valueFrom.secretKeyRef

if (-not $Yes) {
  $what = if ($Dump) { $Dump } else { 'the newest dump' }
  $answer = Read-Host "This REPLACES database '$db' of release $Release with $what. Type the release name to continue"
  if ($answer -ne $Release) { Write-Host 'Nothing changed.'; exit 1 }
}

$api = "$Release-api"
$replicas = [int](K get deployment $api -o jsonpath='{.spec.replicas}')
if ($replicas -lt 1) { $replicas = 1 }
$pod = "$Release-pg-restore"
$failed = $true
try {
  Write-Host "==> Stopping the api ($api)"
  K scale deployment $api --replicas=0 | Out-Null
  K wait --for=delete pod -l "app.kubernetes.io/instance=$Release,app.kubernetes.io/component=api" --timeout=120s | Out-Null

  Write-Host "==> Restoring"
  # FORCE ends leftover connections; the dump is checked before anything is dropped.
  $script = @'
set -eu
f="/backup/${DUMP:-$(ls -t /backup/*.dump | head -1 | xargs basename)}"
[ -f "$f" ] || { echo "no such dump: $f"; ls -l /backup; exit 1; }
pg_restore --list "$f" > /dev/null
echo "restoring $f into $TARGET_DB"
psql -q -d postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS \"$TARGET_DB\" WITH (FORCE)" -c "CREATE DATABASE \"$TARGET_DB\""
pg_restore --no-owner --exit-on-error -d "$TARGET_DB" "$f"
echo "restored: $(psql -At -d "$TARGET_DB" -c "select count(*) from information_schema.tables where table_schema='public'") tables"
'@ -replace "`r", ''
  $manifest = @{
    apiVersion = 'v1'; kind = 'Pod'
    metadata = @{ name = $pod; labels = @{
      'app.kubernetes.io/name' = $sts.spec.selector.matchLabels.'app.kubernetes.io/name'
      'app.kubernetes.io/instance' = $Release; 'app.kubernetes.io/component' = 'backup' } }
    spec = @{
      restartPolicy = 'Never'; enableServiceLinks = $false; automountServiceAccountToken = $false
      securityContext = $sts.spec.template.spec.securityContext
      containers = @(@{
        name = 'restore'; image = $c.image; securityContext = $c.securityContext
        command = @('sh', '-c', $script)
        env = @(
          @{ name = 'PGHOST'; value = "$Release-pg" }, @{ name = 'PGUSER'; value = $user },
          @{ name = 'TARGET_DB'; value = $db }, @{ name = 'DUMP'; value = $Dump },
          @{ name = 'PGPASSWORD'; valueFrom = @{ secretKeyRef = @{ name = $secret.name; key = $secret.key } } })
        resources = @{ requests = @{ cpu = '50m'; memory = '64Mi' }; limits = @{ cpu = '1'; memory = '512Mi' } }
        volumeMounts = @(@{ name = 'backup'; mountPath = '/backup'; readOnly = $true })
      })
      volumes = @(@{ name = 'backup'; persistentVolumeClaim = @{ claimName = "$Release-pg-backup" } })
    }
  }
  $file = [IO.Path]::GetTempFileName()
  [IO.File]::WriteAllText($file, ($manifest | ConvertTo-Json -Depth 10))
  K delete pod $pod --ignore-not-found | Out-Null
  K apply -f $file | Out-Null
  Remove-Item $file
  $deadline = (Get-Date).AddMinutes(30)
  do { Start-Sleep 3; $phase = K get pod $pod -o jsonpath='{.status.phase}' }
  while ($phase -notin 'Succeeded', 'Failed' -and (Get-Date) -lt $deadline)
  K logs $pod | ForEach-Object { Write-Host "    $_" }
  $failed = $phase -ne 'Succeeded'
  K delete pod $pod --ignore-not-found | Out-Null
}
finally {
  Write-Host "==> Starting the api again ($replicas replica(s))"
  K scale deployment $api --replicas=$replicas | Out-Null
  K rollout status deployment $api --timeout=10m | Out-Null
}
if ($failed) { Write-Host "Restore FAILED (pod phase: $phase). The api is running again; check the log lines above." -ForegroundColor Red; exit 1 }
Write-Host "Restore finished." -ForegroundColor Green
