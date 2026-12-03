<#
.SYNOPSIS
  End-to-end test of Hindsight on DevPanel's OVH cluster, through its public URL.

.DESCRIPTION
  1. the api, control plane and PostgreSQL pods are ready
  2. the database volume is Bound on csi-cinder-high-speed
  3. HTTPS works with a valid certificate, and plain HTTP redirects to HTTPS
     authentication: the API answers 401 without its key, the UI's own API 401 without a login
     (the key is read from the release's Secret into memory and never printed)
  4. retain: a fact with a random code word is stored in a fresh test bank
  5. recall: searching for it returns the code word
  6. reflect: the LLM answers with the code word
  With -Full (changes the cluster):
  7. after deleting the PostgreSQL pod, the fact is still there
  8. a pod that is not part of Hindsight cannot reach PostgreSQL (NetworkPolicy)
  9. nor the api, when the release has a NetworkPolicy for it (our own chart)
  The test bank is always deleted at the end.

.EXAMPLE
  .\test-hindsight.ps1
  .\test-hindsight.ps1 -Full
  .\test-hindsight.ps1 -Release hindsight2 -HostName hindsight02.devpanel.app -Full
#>
param(
  [string]$Context   = 'prod@ovh-mks',
  [string]$Namespace = 'prod-2baf2cdd-9762-4a98-82e7-825cfcaf9bfa',
  [string]$Release   = 'hindsight',
  [string]$HostName  = 'hindsight01.devpanel.app',
  # Kong's public IP. Requests go straight to it, so a flaky local DNS cannot fail the test.
  [string]$KongIp    = '51.81.200.179',
  # The Secret holding HINDSIGHT_API_TENANT_API_KEY (chart value secrets.existingSecret).
  [string]$SecretName = "$Release-secrets",
  [switch]$Full
)
# kubectl writes harmless warnings to stderr; under 'Stop' Windows PowerShell 5.1 would abort on
# them, so results are judged only by the checks below.
$ErrorActionPreference = 'Continue'

$base = "https://$HostName"
$bank = 'test-' + (Get-Date -Format 'yyyyMMdd-HHmmss')
$code = 'kiwi-' + (Get-Random -Minimum 1000 -Maximum 9999)
$script:failed = 0

function Write-Check([bool]$ok, [string]$text) {
  if ($ok) { Write-Host "[PASS] $text" -ForegroundColor Green }
  else     { Write-Host "[FAIL] $text" -ForegroundColor Red; $script:failed++ }
}

function K { kubectl --context $Context -n $Namespace @args 2>$null }

# The API key, when the release has one: from the Secret straight into a header file that curl
# reads (-H @file), so it is never printed and never on a command line. Removed at the end.
$script:authFile = $null
$keyB64 = K get secret $SecretName -o jsonpath='{.data.HINDSIGHT_API_TENANT_API_KEY}'
if ($keyB64) {
  $script:authFile = [IO.Path]::GetTempFileName()
  [IO.File]::WriteAllText($script:authFile, 'Authorization: Bearer ' + [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($keyB64)))
}
$keyB64 = $null

# One call to the public API. The JSON body goes through a file: Windows PowerShell 5.1 mangles
# quotes in arguments passed to curl.exe. -NoKey sends the request without the API key.
function Invoke-Api([string]$method, [string]$path, $body, [switch]$NoKey) {
  $out = [IO.Path]::GetTempFileName()
  $curlArgs = @('-s', '-m', '180', '--resolve', "${HostName}:443:${KongIp}", '-X', $method,
            '-o', $out, '-w', '%{http_code}', "$base$path")
  if ($script:authFile -and -not $NoKey) { $curlArgs += @('-H', "@$($script:authFile)") }
  if ($body) {
    $in = [IO.Path]::GetTempFileName()
    [IO.File]::WriteAllText($in, ($body | ConvertTo-Json -Depth 5 -Compress))
    $curlArgs += @('-H', 'Content-Type: application/json', '--data-binary', "@$in")
  }
  $status = curl.exe @curlArgs
  $text = Get-Content -Raw -Encoding UTF8 $out
  Remove-Item $out; if ($body) { Remove-Item $in }
  $json = $null; try { $json = $text | ConvertFrom-Json } catch {}
  [pscustomobject]@{ Code = [int]$status; Json = $json; Text = "$text" }
}

function Test-Recall {
  $r = Invoke-Api POST "/v1/default/banks/$bank/memories/recall" @{ query = 'What is the test code word?' }
  ($r.Code -eq 200) -and (($r.Json.results | ForEach-Object { $_.text }) -join ' ') -match $code
}

Write-Host "Testing $base (Kong $KongIp), bank $bank"

# 1-2. Pods and storage
$pods = K get pods -l "app.kubernetes.io/instance=$Release" -o jsonpath='{range .items[*]}{.metadata.labels.app\.kubernetes\.io/component}={.status.containerStatuses[0].ready} {end}'
Write-Check ($pods -match 'api=true') "api pod is ready"
Write-Check ($pods -match 'control-plane=true') "control plane pod is ready"
$pg = K get pod "$Release-pg-0" -o jsonpath='{.status.containerStatuses[0].ready}'
Write-Check ($pg -eq 'true') "PostgreSQL pod is ready"
$pvc = K get pvc "data-$Release-pg-0" -o jsonpath='{.status.phase} {.spec.storageClassName}'
Write-Check ($pvc -eq 'Bound csi-cinder-high-speed') "database volume is Bound on csi-cinder-high-speed (got '$pvc')"

# 3. HTTPS with a certificate curl trusts (no -k), and HTTP redirected to HTTPS
$tls = curl.exe -s -o NUL -m 30 --resolve "${HostName}:443:${KongIp}" -w '%{http_code} %{ssl_verify_result}' "$base/"
Write-Check ($tls -match '^(200|307|308) 0$') "HTTPS answers with a valid certificate (got '$tls')"
$http = curl.exe -s -o NUL -m 30 --resolve "${HostName}:80:${KongIp}" -w '%{http_code} %{redirect_url}' "http://$HostName/"
Write-Check ($http -match '^30[1278] https://') "plain HTTP redirects to HTTPS (got '$http')"

# Authentication: without the key the API refuses, and so does the UI's own API without a login.
if ($script:authFile) {
  $r = Invoke-Api GET '/v1/default/banks' $null -NoKey
  Write-Check ($r.Code -eq 401) "the API refuses a request without the API key (HTTP $($r.Code))"
  $r = Invoke-Api GET '/api/banks' $null -NoKey
  Write-Check ($r.Code -eq 401) "the UI's API refuses a request without a login (HTTP $($r.Code))"
} else {
  Write-Host "[NOTE] Secret $SecretName has no HINDSIGHT_API_TENANT_API_KEY entry, so authentication is OFF for this release and anyone with the URL can use it." -ForegroundColor Yellow
}

try {
  # 4. Retain
  $r = Invoke-Api POST "/v1/default/banks/$bank/memories" @{ items = @(@{ content = "The test code word for this Hindsight deployment is $code." }) }
  Write-Check ($r.Code -eq 200 -and $r.Json.success) "retain stores a fact (HTTP $($r.Code))"

  # 5. Recall
  Write-Check (Test-Recall) "recall finds the code word $code"

  # 6. Reflect (the LLM answers from the bank)
  $r = Invoke-Api POST "/v1/default/banks/$bank/reflect" @{ query = 'What is the test code word? Answer with the word only.' }
  Write-Check ($r.Code -eq 200 -and $r.Json.text -match $code) "reflect answers with the code word (HTTP $($r.Code))"

  if ($Full) {
    # 7. Data survives the database pod
    Write-Host "Deleting $Release-pg-0..."
    K delete pod "$Release-pg-0" | Out-Null
    K wait --for=condition=Ready "pod/$Release-pg-0" --timeout=300s | Out-Null
    $deadline = (Get-Date).AddSeconds(90); $kept = $false
    do { $kept = Test-Recall; if (-not $kept) { Start-Sleep 5 } } while (-not $kept -and (Get-Date) -lt $deadline)
    Write-Check $kept "the fact is still there after the database pod was recreated"

    # 8. NetworkPolicy: an outsider pod gets no answer from PostgreSQL
    # Run the probe pod, wait until it has finished, then read its log. (Attaching with
    # "run -i" loses the output under Windows PowerShell.)
    K delete pod np-test --ignore-not-found | Out-Null
    # '--' is quoted: PowerShell swallows a bare -- passed to a function.
    K run np-test --restart=Never --image=postgres:17 --command '--' pg_isready -h "$Release-pg" -p 5432 -t 8 | Out-Null
    $deadline = (Get-Date).AddSeconds(120)
    do { Start-Sleep 3; $phase = K get pod np-test -o jsonpath='{.status.phase}' }
    while ($phase -notin 'Succeeded', 'Failed' -and (Get-Date) -lt $deadline)
    $probe = K logs np-test
    K delete pod np-test --ignore-not-found | Out-Null
    Write-Check ("$probe" -match 'no response') "a pod outside Hindsight cannot reach PostgreSQL (got '$("$probe".Trim())')"

    # 9. NetworkPolicy on the api (our own chart; the official chart has none): the same outsider
    # gets no connection to the api Service either. curl prints 000 when it cannot connect.
    if (K get networkpolicy "$Release-api" -o name) {
      K delete pod np-test-api --ignore-not-found | Out-Null
      K run np-test-api --restart=Never --image=curlimages/curl:8.11.1 --command '--' curl -s -m 8 -o /dev/null -w '%{http_code}' "http://$Release-api:8888/health" | Out-Null
      $deadline = (Get-Date).AddSeconds(120)
      do { Start-Sleep 3; $phase = K get pod np-test-api -o jsonpath='{.status.phase}' }
      while ($phase -notin 'Succeeded', 'Failed' -and (Get-Date) -lt $deadline)
      $probe = K logs np-test-api
      K delete pod np-test-api --ignore-not-found | Out-Null
      Write-Check ("$probe".Trim() -eq '000') "a pod outside Hindsight cannot reach the api (got HTTP '$("$probe".Trim())')"
    }
  }
}
finally {
  # Always remove the test bank, even if a check failed or the run was interrupted.
  $d = Invoke-Api DELETE "/v1/default/banks/$bank" $null
  Write-Host "Deleted test bank $bank (HTTP $($d.Code))"
  if ($script:authFile) { Remove-Item $script:authFile -Force }
}

if ($script:failed) { Write-Host "$($script:failed) check(s) failed." -ForegroundColor Red }
else { Write-Host "All checks passed." -ForegroundColor Green }
exit $script:failed
