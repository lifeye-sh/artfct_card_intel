<#
.SYNOPSIS
  ARTFCT Card-Intel — Bare-Metal Off-site Disaster Recovery Script (Windows PowerShell 5.1 / 7+)
.DESCRIPTION
  Zero Web dependency: pulls encrypted DB backup from off-site OSS/S3 bucket,
  verifies SHA-256, decrypts with Recovery Passphrase, restores 6-Schema PG18,
  rolls migrations forward, re-encrypts secrets under target master key, and
  runs 10-gate Pure-DB QA.
#>
[CmdletBinding()]
param(
  [switch]$List,
  [string]$BackupId = "",
  [ValidateSet("empty_full", "locked_merge", "force_overwrite")]
  [string]$Mode = "empty_full",
  [string]$ConfirmTargetDb = "",
  [string]$EnvFile = ""
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$DeployDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ServiceRoot = Split-Path -Parent $DeployDir
if (-not $EnvFile) {
  $EnvFile = Join-Path $DeployDir ".env.prod"
}

if (Test-Path $EnvFile) {
  Write-Host "[DR] Loading environment from $EnvFile"
  foreach ($raw in (Get-Content -Path $EnvFile -Encoding UTF8)) {
    $line = $raw.Trim()
    if (-not $line -or $line.StartsWith("#") -or -not $line.Contains("=")) { continue }
    $idx = $line.IndexOf("=")
    $k = $line.Substring(0, $idx).Trim()
    $v = $line.Substring($idx + 1).Trim()
    if ($v.Length -ge 2 -and (($v.StartsWith('"') -and $v.EndsWith('"')) -or ($v.StartsWith("'") -and $v.EndsWith("'")))) {
      $v = $v.Substring(1, $v.Length - 2)
    }
    if ($k -and -not [Environment]::GetEnvironmentVariable($k)) {
      [Environment]::SetEnvironmentVariable($k, $v, "Process")
    }
  }
}

if (-not $env:CARD_INTEL_DATABASE_URL -and $env:CARD_INTEL_PG_PASSWORD) {
  $pgUser = if ($env:CARD_INTEL_PG_USER) { $env:CARD_INTEL_PG_USER } else { "artfct_card_intel" }
  $pgDb   = if ($env:CARD_INTEL_PG_DB) { $env:CARD_INTEL_PG_DB } else { "artfct_card_intel" }
  $pgPort = if ($env:CARD_INTEL_PG_PORT) { $env:CARD_INTEL_PG_PORT } else { "5439" }
  $env:CARD_INTEL_DATABASE_URL = "postgresql://${pgUser}:$($env:CARD_INTEL_PG_PASSWORD)@127.0.0.1:${pgPort}/${pgDb}"
}

function Prompt-IfEmpty {
  param(
    [string]$VarName,
    [string]$Label,
    [switch]$Secret
  )
  $cur = [Environment]::GetEnvironmentVariable($VarName)
  if (-not $cur) {
    if ($Secret) {
      $sec = Read-Host -Prompt $Label -AsSecureString
      $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
      try { $val = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr) }
      finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
    } else {
      $val = Read-Host -Prompt $Label
    }
    if (-not $val) { throw "Missing required parameter: $VarName" }
    [Environment]::SetEnvironmentVariable($VarName, $val.Trim(), "Process")
  }
}

Prompt-IfEmpty -VarName "CARD_INTEL_BACKUP_REMOTE_DRIVER" -Label "Remote driver (aliyun_oss / s3_compatible)"
Prompt-IfEmpty -VarName "CARD_INTEL_BACKUP_REMOTE_ENDPOINT" -Label "Remote endpoint URL"
Prompt-IfEmpty -VarName "CARD_INTEL_BACKUP_REMOTE_BUCKET" -Label "Private backup bucket name"
Prompt-IfEmpty -VarName "CARD_INTEL_BACKUP_REMOTE_ACCESS_KEY_ID" -Label "Remote Access Key ID"
Prompt-IfEmpty -VarName "CARD_INTEL_BACKUP_REMOTE_ACCESS_KEY_SECRET" -Label "Remote Access Key Secret" -Secret

Push-Location $ServiceRoot
try {
  if ($List) {
    Write-Host "[DR] Listing available off-site recovery points..."
    & python -u -m db_ops.cli dr-list --offline
    exit $LASTEXITCODE
  }

  Prompt-IfEmpty -VarName "CARD_INTEL_BACKUP_PASSPHRASE" -Label "Off-site Recovery Passphrase" -Secret

  $cliArgs = @("-u", "-m", "db_ops.cli", "dr-restore", "--mode", $Mode)
  if ($BackupId) { $cliArgs += @("--backup-id", $BackupId) }
  if ($ConfirmTargetDb) { $cliArgs += @("--confirm-target-db", $ConfirmTargetDb) }

  Write-Host "[DR] Starting off-site PostgreSQL 18 disaster recovery (mode=$Mode)..."
  & python @cliArgs
  if ($LASTEXITCODE -ne 0) {
    throw "Off-site DR restore exited with code $LASTEXITCODE"
  }

  Write-Host ""
  Write-Host "[DR] SUCCESS! Off-site database recovery & 10-gate QA passed."
  Write-Host "[DR] Next step: start services via '.\deploy\deploy.ps1 -Action up'"
} finally {
  Pop-Location
}
