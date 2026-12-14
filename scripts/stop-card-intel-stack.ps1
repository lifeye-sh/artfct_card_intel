<#
.SYNOPSIS
  Stop the ARTFCT Card-Intel local stack cleanly (preserving PostgreSQL 18 data volume):
  1) Latest App Prototype v2 (:3000)
  2) Card-Intel Web Admin Console (:3100)
  3) PostgreSQL 18 container (docker compose stop, unless -KeepDb is passed)

.PARAMETER KeepDb
  Keep PostgreSQL 18 container running while stopping Node web servers.

.PARAMETER SkipPrototype
  Do not stop port 3000.
#>
[CmdletBinding()]
param(
  [switch]$KeepDb,
  [switch]$SkipPrototype
)

$ErrorActionPreference = "Continue"

$CardIntelRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$ComposeFile   = Join-Path $CardIntelRoot "docker-compose.yml"
$RunDir        = Join-Path $CardIntelRoot ".run"

function Stop-ProcessTreeByPid {
  param([int]$TargetPid, [string]$Label)
  $proc = Get-Process -Id $TargetPid -ErrorAction SilentlyContinue
  if (-not $proc) { return $false }
  Write-Host "  Stopping $Label (PID $TargetPid)..." -ForegroundColor Yellow
  & taskkill.exe /PID $TargetPid /T /F *> $null
  return $true
}

function Stop-ServiceByPidFileOrPort {
  param(
    [string]$PidFile,
    [int]$Port,
    [string]$ExpectedCmdToken,
    [string]$Label
  )
  $stoppedAny = $false

  if (Test-Path $PidFile) {
    $lines = Get-Content -Path $PidFile -ErrorAction SilentlyContinue
    foreach ($line in $lines) {
      $trimmed = $line.Trim()
      if ($trimmed -match '^\d+$') {
        if (Stop-ProcessTreeByPid -TargetPid ([int]$trimmed) -Label $Label) {
          $stoppedAny = $true
        }
      }
    }
    Remove-Item -Path $PidFile -Force -ErrorAction SilentlyContinue
  }

  # Also check if a matching server is still listening on the target port (e.g. started manually)
  $conns = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
  if ($conns) {
    $ownerPids = $conns | Select-Object -ExpandProperty OwningProcess -Unique
    foreach ($opid in $ownerPids) {
      $cim = Get-CimInstance Win32_Process -Filter "ProcessId=$opid" -ErrorAction SilentlyContinue
      $cmd = if ($cim -and $cim.CommandLine) { $cim.CommandLine } else { "" }
      if ($cmd -and ($cmd -like "*$ExpectedCmdToken*")) {
        if (Stop-ProcessTreeByPid -TargetPid ([int]$opid) -Label "$Label (port $Port)") {
          $stoppedAny = $true
        }
      } elseif ($opid) {
        Write-Warning "Port $Port is owned by PID $opid ($($cim.Name)) which does not match '$ExpectedCmdToken'; leaving it untouched."
      }
    }
  }

  if (-not $stoppedAny) {
    Write-Host "  $Label is already stopped." -ForegroundColor DarkGray
  }
}

Write-Host "=== ARTFCT Card-Intel Stack Shutdown ===" -ForegroundColor Cyan

# 1) Stop App Prototype v2 (:3000)
if (-not $SkipPrototype) {
  Write-Host "[1/3] Stopping App Prototype v2 (port 3000)..." -ForegroundColor Cyan
  Stop-ServiceByPidFileOrPort `
    -PidFile (Join-Path $RunDir "app-v2-prototype.pid") `
    -Port 3000 `
    -ExpectedCmdToken "artfct_app_v2_2026-12-08" `
    -Label "App Prototype v2"
} else {
  Write-Host "[1/3] Skipping App Prototype v2 (-SkipPrototype)." -ForegroundColor DarkGray
}

# 2) Stop Card-Intel Pipeline Worker & Web Admin Console (:3100)
Write-Host "[2/3] Stopping Card-Intel Pipeline Worker & Web Admin Console (port 3100)..." -ForegroundColor Cyan
$workerPidFile = Join-Path $RunDir "card-intel-worker.pid"
if (Test-Path $workerPidFile) {
  $wLines = Get-Content -Path $workerPidFile -ErrorAction SilentlyContinue
  foreach ($wl in $wLines) {
    $t = $wl.Trim()
    if ($t -match '^\d+$') {
      [void](Stop-ProcessTreeByPid -TargetPid ([int]$t) -Label "Card-Intel Pipeline Worker")
    }
  }
  Remove-Item -Path $workerPidFile -Force -ErrorAction SilentlyContinue
}
Stop-ServiceByPidFileOrPort `
  -PidFile (Join-Path $RunDir "card-intel-web.pid") `
  -Port 3100 `
  -ExpectedCmdToken "card-intel\web" `
  -Label "Card-Intel Web"

# 3) Stop PostgreSQL 18 container (keeps persistent volume intact)
if ($KeepDb) {
  Write-Host "[3/3] Keeping PostgreSQL 18 container running (-KeepDb)." -ForegroundColor Yellow
} else {
  Write-Host "[3/3] Stopping PostgreSQL 18 container (data volume preserved)..." -ForegroundColor Cyan
  docker info --format "{{.ServerVersion}}" *> $null
  if ($LASTEXITCODE -eq 0) {
    docker compose -f $ComposeFile stop | Out-Host
  } else {
    Write-Host "      Docker daemon not running; skipping container stop." -ForegroundColor DarkGray
  }
}

Start-Sleep -Milliseconds 600
$p3100 = Get-NetTCPConnection -LocalPort 3100 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
$p3000 = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1

Write-Host ""
Write-Host "=== Shutdown Summary ===" -ForegroundColor Green
Write-Host ("  Port 3100 (Card-Intel) : " + $(if ($p3100) { "STILL LISTENING (PID $($p3100.OwningProcess))" } else { "STOPPED" }))
if (-not $SkipPrototype) {
  Write-Host ("  Port 3000 (App v2)     : " + $(if ($p3000) { "STILL LISTENING (PID $($p3000.OwningProcess))" } else { "STOPPED" }))
}
Write-Host ("  PostgreSQL 18 (5439)   : " + $(if ($KeepDb) { "KEPT RUNNING" } else { "STOPPED (volume preserved)" }))
