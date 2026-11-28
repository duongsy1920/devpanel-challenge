<#
.SYNOPSIS
  End-to-end test of Kong's friendly error page (Part 2).

.DESCRIPTION
  Takes the site down (scale to 0), checks what Kong answers, then brings the site back:
    1. the site answers 200 before the test
    2. with no pods, the Endpoints list is empty
    3. a browser (Accept: text/html) gets 503 + our page, with Kong's message and request ID filled in
    4. an API client (Accept: application/json) still gets 503 + JSON
    5. after scaling back to 1, the site returns 200 (and how long the 503 lasted)
  The site is always scaled back to 1, even when a check fails.
  -SkipOutage only runs check 1 and changes nothing on the cluster.

.EXAMPLE
  .\test-error-page.ps1
  .\test-error-page.ps1 -SkipOutage
#>
param(
  [string]$Context    = 'prod@ovh-mks',
  [string]$Namespace  = 'prod-2baf2cdd-9762-4a98-82e7-825cfcaf9bfa',
  [string]$Deployment = 'prod-e02dbc-e8e561-y09uh6evb0wb',
  [string]$SiteHost   = 'prod-e02dbc-e8e561-y09uh6evb0wb.devpanel.app',
  # Kong's public IP. Requests go straight to it, so a flaky local DNS cannot fail the test.
  [string]$KongIp     = '51.81.200.179',
  [switch]$SkipOutage
)

# A caller may run with 'Stop'. In Windows PowerShell 5.1 that turns
# kubectl's harmless stderr warning ("v1 Endpoints is deprecated") into a terminating error, so
# this script sets its own preference and judges results only by the checks below.
$ErrorActionPreference = 'Continue'

$url = "https://$SiteHost/"
$resolve = "${SiteHost}:443:${KongIp}"
$script:failed = 0

function Write-Check([bool]$ok, [string]$text) {
  if ($ok) { Write-Host "[PASS] $text" -ForegroundColor Green }
  else     { Write-Host "[FAIL] $text" -ForegroundColor Red; $script:failed++ }
}

# One request through Kong. Returns status, content type and body.
function Invoke-Site([string]$accept) {
  $bodyFile = [IO.Path]::GetTempFileName()
  $meta = curl.exe -s --resolve $resolve -H "Accept: $accept" -o $bodyFile -w "%{http_code} %{content_type}" $url
  $body = Get-Content -Raw -Encoding UTF8 $bodyFile
  Remove-Item $bodyFile
  $code, $type = "$meta" -split ' ', 2
  [pscustomobject]@{ Code = [int]$code; Type = "$type"; Body = "$body" }
}

function Get-EndpointIps {
  "$(kubectl --context $Context -n $Namespace get endpoints $Deployment -o jsonpath='{.subsets[*].addresses[*].ip}' 2>$null)".Trim()
}

function Set-Replicas([int]$n) {
  kubectl --context $Context -n $Namespace scale deployment $Deployment --replicas=$n | Out-Null
}

Write-Host "Testing $url (Kong $KongIp)"

# 1. Healthy before the test. A site that was just scaled back up needs about a minute to start,
# so wait for it (up to 3 minutes) instead of failing at once; that happened in the rehearsal.
$deadline = (Get-Date).AddSeconds(180)
do { $r = Invoke-Site 'text/html'; if ($r.Code -ne 200) { Start-Sleep 3 } }
while ($r.Code -ne 200 -and (Get-Date) -lt $deadline)
Write-Check ($r.Code -eq 200) "site is up before the test (got $($r.Code))"

if ($SkipOutage) {
  Write-Host "-SkipOutage: nothing changed on the cluster."
  exit $script:failed
}

try {
  # 2. Take the site down and wait for Kubernetes to empty the Endpoints.
  Write-Host "Scaling $Deployment to 0..."
  Set-Replicas 0
  $deadline = (Get-Date).AddSeconds(90)
  while ((Get-EndpointIps) -and (Get-Date) -lt $deadline) { Start-Sleep 2 }
  Write-Check (-not (Get-EndpointIps)) "Endpoints are empty with 0 pods"

  # Kong notices the empty upstream within a few seconds.
  $deadline = (Get-Date).AddSeconds(30)
  do { $html = Invoke-Site 'text/html'; if ($html.Code -ne 503) { Start-Sleep 2 } }
  while ($html.Code -ne 503 -and (Get-Date) -lt $deadline)

  # 3. Browser view: our page, still a 503.
  Write-Check ($html.Code -eq 503) "browser gets HTTP 503 (got $($html.Code))"
  Write-Check ($html.Type -like 'text/html*') "browser gets text/html (got $($html.Type))"
  Write-Check ($html.Body -match 'This site is temporarily unavailable') "browser gets our friendly page"
  Write-Check ($html.Body -match 'few minutes') "page asks the visitor to wait a few minutes"
  Write-Check ($html.Body -match 'contact support') "page shows the support contact"
  Write-Check ($html.Body -match 'http-equiv="refresh"') "page refreshes by itself"
  Write-Check ($html.Body -match 'failure to get a peer from the ring-balancer') "Kong filled in its error message"
  Write-Check ($html.Body -match 'Request ID: [0-9a-f]{16,}') "Kong filled in the request ID"
  Write-Check ($html.Body -notmatch '%s') "no unfilled %s placeholder left"

  # 4. API view: JSON stays JSON.
  $json = Invoke-Site 'application/json'
  Write-Check ($json.Code -eq 503) "API client gets HTTP 503 (got $($json.Code))"
  Write-Check ($json.Type -like 'application/json*') "API client gets application/json (got $($json.Type))"
  $message = $null
  try { $message = ($json.Body | ConvertFrom-Json).message } catch {}
  Write-Check ($message -match 'failure to get a peer') "API client gets Kong's JSON error, not HTML"
}
finally {
  # 5. Always bring the site back, even if a check above failed or the script was interrupted.
  Write-Host "Scaling $Deployment back to 1..."
  Set-Replicas 1
  $start = Get-Date
  $deadline = $start.AddSeconds(240)
  do { $code = (Invoke-Site 'text/html').Code; if ($code -ne 200) { Start-Sleep 3 } }
  while ($code -ne 200 -and (Get-Date) -lt $deadline)
  $seconds = [int]((Get-Date) - $start).TotalSeconds
  Write-Check ($code -eq 200) "site is back with 200 after about $seconds s"
}

if ($script:failed) { Write-Host "$($script:failed) check(s) failed." -ForegroundColor Red }
else { Write-Host "All checks passed." -ForegroundColor Green }
exit $script:failed
