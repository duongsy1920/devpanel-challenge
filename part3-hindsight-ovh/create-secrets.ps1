<#
.SYNOPSIS
  Creates or updates the Secret "hindsight-secrets" that values-ovh.yaml points to.

.DESCRIPTION
  Asks for the LLM API key in a hidden prompt and generates a random database password, so neither
  is typed on screen, printed, or written to git. If the Secret already exists, its database
  password is kept (PostgreSQL only reads it when the volume is first initialised) and only the
  LLM key is replaced.

.EXAMPLE
  .\create-secrets.ps1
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
$ErrorActionPreference = 'Stop'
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
  [IO.File]::WriteAllText($tmp, "postgres-password=$pgPassword`nHINDSIGHT_API_LLM_API_KEY=$key`n")
  kubectl --context $Context -n $Namespace create secret generic $Name --from-env-file=$tmp --dry-run=client -o yaml |
    kubectl --context $Context -n $Namespace apply -f -
} finally {
  Remove-Item $tmp -Force
  $key = $null; $pgPassword = $null
}
Write-Host "Secret $Name is ready (values not shown)."

