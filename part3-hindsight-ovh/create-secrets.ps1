<#
.SYNOPSIS
  Creates or updates the Secret the Hindsight chart reads (chart value secrets.existingSecret).

.DESCRIPTION
  Asks for the LLM API key in a hidden prompt and generates what is missing: a random database
  password, the API key (chart value auth.apiKeyKey) and the UI access key (auth.uiAccessKeyKey).
  Nothing is typed on screen, printed, or written to git. Values the Secret already holds are kept
  (PostgreSQL only reads its password when the volume is first initialised); only the LLM key is
  replaced.

.EXAMPLE
  .\create-secrets.ps1
  .\create-secrets.ps1 -Name hindsight2-secrets
#>
param(
  [string]$Context   = 'prod@ovh-mks',
  [string]$Namespace = 'prod-2baf2cdd-9762-4a98-82e7-825cfcaf9bfa',
  [string]$Name      = 'hindsight-secrets'
)
$ErrorActionPreference = 'Stop'

$secure = Read-Host -AsSecureString 'Anthropic API key (hidden)'
$key = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
if (-not $key) { throw 'No key entered.' }

# "not found" on the first run is expected. Under 'Stop', Windows PowerShell 5.1 turns kubectl's
# stderr into a terminating error, so this one call runs with 'Continue'.
$ErrorActionPreference = 'Continue'
$existing = kubectl --context $Context -n $Namespace get secret $Name -o jsonpath='{.data.postgres-password}' 2>$null
$existingApi = kubectl --context $Context -n $Namespace get secret $Name -o jsonpath='{.data.HINDSIGHT_API_TENANT_API_KEY}' 2>$null
$existingUi  = kubectl --context $Context -n $Namespace get secret $Name -o jsonpath='{.data.HINDSIGHT_CP_ACCESS_KEY}' 2>$null
$ErrorActionPreference = 'Stop'

# 32 random bytes as hex: URL-safe and header-safe.
function New-Key {
  $b = New-Object byte[] 32
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  -join ($b | ForEach-Object { $_.ToString('x2') })
}
function Get-OrNew([string]$b64, [string]$what) {
  if ($b64) { Write-Host "Keeping the existing $what."; [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b64)) }
  else { Write-Host "Generated a new random $what."; New-Key }
}
# The chart's authentication (auth.enabled): the key API clients and the UI send to the api, and
# the key a person types on the UI's login page.
$apiKey = Get-OrNew $existingApi 'API key'
$uiKey  = Get-OrNew $existingUi 'UI access key'
if ($existing) {
  $pgPassword = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($existing))
  Write-Host "Keeping the existing database password."
} else {
  $bytes = New-Object byte[] 24
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $pgPassword = [Convert]::ToBase64String($bytes) -replace '[+/=]', 'x'
  Write-Host "Generated a new random database password."
}

# The values go through a temporary file, not the command line, so they never appear in the
# process list; the file is removed right after.
$tmp = [IO.Path]::GetTempFileName()
try {
  [IO.File]::WriteAllText($tmp, "postgres-password=$pgPassword`nHINDSIGHT_API_LLM_API_KEY=$key`nHINDSIGHT_API_TENANT_API_KEY=$apiKey`nHINDSIGHT_CP_ACCESS_KEY=$uiKey`n")
  kubectl --context $Context -n $Namespace create secret generic $Name --from-env-file=$tmp --dry-run=client -o yaml |
    kubectl --context $Context -n $Namespace apply -f -
} finally {
  Remove-Item $tmp -Force
  $key = $null; $pgPassword = $null; $apiKey = $null; $uiKey = $null
}
Write-Host "Secret $Name is ready (values not shown)."

