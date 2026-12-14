<#
.SYNOPSIS
  Start the ARTFCT Card-Intel local stack:
  1) PostgreSQL 18 container (artfct-card-intel-pg18 on port 5439)
  2) Card-Intel Web Admin Console (http://localhost:3100)
  3) Latest App Prototype v2 (http://127.0.0.1:3000)

.PARAMETER Dev
  Start card-intel/web in `pnpm dev` mode instead of production `pnpm start`.

.PARAMETER SkipPrototype
  Start only PG 18 and card-intel/web (:3100), skipping the App v2 prototype (:3000).

.PARAMETER OpenBrowser
  Open http://localhost:3100 and http://127.0.0.1:3000 in the default browser after startup.

.PARAMETER PrototypeDir
  Path to the latest App v2 prototype directory.
#>
[CmdletBinding()]
param(
  [switch]$Dev,
  [switch]$SkipPrototype,
  [switch]$SkipWorker,
  [switch]$OpenBrowser,
  [string]$PrototypeDir = $env:ARTFCT_APP_PROTOTYPE_DIR
)

$ErrorActionPreference = "Stop"

$CardIntelRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$ComposeFile   = Join-Path $CardIntelRoot "docker-compose.yml"
$WebDir        = Join-Path $CardIntelRoot "web"
$RunDir        = Join-Path $CardIntelRoot ".run"
$DefaultProto  = "E:\AIAgents\claude\tgc\design\ARTFCT_2026-12-05\02_app_prototype_and_ocr\artfct_app_v2_2026-12-08"

if ([string]::IsNullOrWhiteSpace($PrototypeDir)) {
  $PrototypeDir = $DefaultProto
}

New-Item -ItemType Directory -Path $RunDir -Force | Out-Null

function Get-ListeningPid {
  param([int]$Port)
  $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($conn) { return [int]$conn.OwningProcess }
  return $null
}

function Wait-HttpReady {
  param(
    [string]$Url,
    [int]$TimeoutSec = 60
  )
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    try {
      $resp = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 3 -ErrorAction Stop
      if ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 500) {
        return $true
      }
    } catch {
      if ($_.Exception.Response) {
        $code = [int]$_.Exception.Response.StatusCode
        if ($code -ge 200 -and $code -lt 500) {
          return $true
        }
      }
    }
    Start-Sleep -Milliseconds 1000
  }
  return $false
}

function Ensure-DockerReady {
  docker info --format "{{.ServerVersion}}" *> $null
  if ($LASTEXITCODE -eq 0) {
    return
  }
  $dockerExe = "C:\Program Files\Docker\Docker\Docker Desktop.exe"
  if (-not (Test-Path $dockerExe)) {
    throw "Docker daemon is not running and Docker Desktop was not found at '$dockerExe'."
  }
  Write-Host "[1/3] Docker Desktop not running; launching Docker Desktop..." -ForegroundColor Yellow
  Start-Process -FilePath $dockerExe -WindowStyle Minimized
  $deadline = (Get-Date).AddSeconds(90)
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Seconds 3
    docker info --format "{{.ServerVersion}}" *> $null
    if ($LASTEXITCODE -eq 0) {
      Write-Host "      Docker Desktop is ready." -ForegroundColor Green
      return
    }
  }
  throw "Timed out waiting for Docker Desktop daemon to become ready."
}

Write-Host "=== ARTFCT Card-Intel Stack Startup ===" -ForegroundColor Cyan

# 1) PostgreSQL 18 Container
Write-Host "[1/3] Starting PostgreSQL 18 (port 5439)..." -ForegroundColor Cyan
Ensure-DockerReady
docker compose -f $ComposeFile up -d | Out-Host
if ($LASTEXITCODE -ne 0) {
  throw "Failed to start PostgreSQL 18 container via docker compose."
}

$pgReady = $false
$pgDeadline = (Get-Date).AddSeconds(45)
while ((Get-Date) -lt $pgDeadline) {
  docker exec artfct-card-intel-pg18 pg_isready -U artfct_card_intel -d artfct_card_intel *> $null
  if ($LASTEXITCODE -eq 0) {
    $pgReady = $true
    break
  }
  Start-Sleep -Seconds 2
}
if (-not $pgReady) {
  throw "PostgreSQL 18 container did not become ready within 45s."
}
Write-Host "      PostgreSQL 18 is healthy on localhost:5439." -ForegroundColor Green

# 2) Card-Intel Web Admin Console (:3100)
Write-Host "[2/3] Starting Card-Intel Web Admin Console (port 3100)..." -ForegroundColor Cyan
$webPidFile = Join-Path $RunDir "card-intel-web.pid"
$webLogOut  = Join-Path $RunDir "card-intel-web.log"
$webLogErr  = Join-Path $RunDir "card-intel-web.err.log"
$existing3100 = Get-ListeningPid -Port 3100

if ($existing3100) {
  Write-Host "      Port 3100 already listening (PID $existing3100) - skipping duplicate launch." -ForegroundColor Yellow
  Set-Content -Path $webPidFile -Value "$existing3100" -Encoding ASCII
} else {
  $buildMarker = Join-Path $WebDir ".next\BUILD_ID"
  if ((-not $Dev) -and (-not (Test-Path $buildMarker))) {
    Write-Host "      Production .next build not found; running pnpm build first..." -ForegroundColor Yellow
    Push-Location $WebDir
    try {
      pnpm build
      if ($LASTEXITCODE -ne 0) { throw "card-intel/web pnpm build failed." }
    } finally {
      Pop-Location
    }
  }

  $webCmd = if ($Dev) { "pnpm dev" } else { "pnpm start" }
  $webProc = Start-Process -FilePath "cmd.exe" `
    -ArgumentList "/c", $webCmd `
    -WorkingDirectory $WebDir `
    -WindowStyle Hidden `
    -RedirectStandardOutput $webLogOut `
    -RedirectStandardError $webLogErr `
    -PassThru

  if (-not (Wait-HttpReady -Url "http://127.0.0.1:3100/login" -TimeoutSec 60)) {
    throw "Card-Intel Web did not respond on http://127.0.0.1:3100/login within 60s. Check $webLogErr"
  }
  $listen3100 = Get-ListeningPid -Port 3100
  $pids3100 = @($webProc.Id)
  if ($listen3100 -and ($listen3100 -ne $webProc.Id)) { $pids3100 += $listen3100 }
  Set-Content -Path $webPidFile -Value ($pids3100 -join "`n") -Encoding ASCII
  Write-Host "      Card-Intel Web ready at http://localhost:3100 (PID $($pids3100 -join ', '))." -ForegroundColor Green
}

# 2.5) Standalone Card-Intel Pipeline Worker (Python)
$workerStatus = "SKIPPED"
if (-not $SkipWorker) {
  Write-Host "[2.5/3] Starting Card-Intel Pipeline Worker (standalone daemon)..." -ForegroundColor Cyan
  $workerPidFile = Join-Path $RunDir "card-intel-worker.pid"
  $workerLogOut  = Join-Path $RunDir "card-intel-worker.log"
  $workerLogErr  = Join-Path $RunDir "card-intel-worker.err.log"
  $existingWorker = $null
  if (Test-Path $workerPidFile) {
    $savedPid = (Get-Content -Path $workerPidFile -ErrorAction SilentlyContinue | Select-Object -First 1)
    if ($savedPid -and ($savedPid.Trim() -match '^\d+$')) {
      $p = Get-Process -Id ([int]$savedPid.Trim()) -ErrorAction SilentlyContinue
      if ($p) { $existingWorker = [int]$savedPid.Trim() }
    }
  }
  if ($existingWorker) {
    Write-Host "      Pipeline Worker already running (PID $existingWorker) - skipping duplicate launch." -ForegroundColor Yellow
    $workerStatus = "RUNNING (PID $existingWorker)"
  } else {
    $workerProc = Start-Process -FilePath "python" `
      -ArgumentList "-u", "-m", "worker.main" `
      -WorkingDirectory $CardIntelRoot `
      -WindowStyle Hidden `
      -RedirectStandardOutput $workerLogOut `
      -RedirectStandardError $workerLogErr `
      -PassThru
    Start-Sleep -Milliseconds 1200
    if ($workerProc.HasExited) {
      Write-Warning "Pipeline Worker exited early (code $($workerProc.ExitCode)). Check $workerLogErr"
      $workerStatus = "FAILED"
    } else {
      Set-Content -Path $workerPidFile -Value "$($workerProc.Id)" -Encoding ASCII
      $workerStatus = "RUNNING (PID $($workerProc.Id))"
      Write-Host "      Pipeline Worker ready ($workerStatus)." -ForegroundColor Green
    }
  }
}

# 3) Latest App Prototype v2 (:3000)
$protoStatus = "SKIPPED"
if (-not $SkipPrototype) {
  Write-Host "[3/3] Starting Latest App Prototype v2 (port 3000)..." -ForegroundColor Cyan
  if (-not (Test-Path $PrototypeDir)) {
    Write-Warning "Prototype directory not found: $PrototypeDir (skipping :3000)"
    $protoStatus = "NOT_FOUND"
  } elseif (-not (Test-Path (Join-Path $PrototypeDir "node_modules"))) {
    Write-Warning "Prototype node_modules missing in $PrototypeDir. Run 'pnpm install --ignore-workspace' first."
    $protoStatus = "DEPS_MISSING"
  } else {
    $protoEnvFile = Join-Path $PrototypeDir ".env.local"
    if (-not (Test-Path $protoEnvFile)) {
      Set-Content -Path $protoEnvFile -Value "CARD_INTEL_API_BASE_URL=http://127.0.0.1:3100`r`nCARD_INTEL_FALLBACK_TO_SQLITE=1" -Encoding UTF8
    }

    $protoPidFile = Join-Path $RunDir "app-v2-prototype.pid"
    $protoLogOut  = Join-Path $RunDir "app-v2-prototype.log"
    $protoLogErr  = Join-Path $RunDir "app-v2-prototype.err.log"
    $existing3000 = Get-ListeningPid -Port 3000

    if ($existing3000) {
      Write-Host "      Port 3000 already listening (PID $existing3000) - skipping duplicate launch." -ForegroundColor Yellow
      Set-Content -Path $protoPidFile -Value "$existing3000" -Encoding ASCII
      $protoStatus = "RUNNING (PID $existing3000)"
    } else {
      $protoCmd = "set NODE_OPTIONS=--no-deprecation&& npx next dev --port 3000 --hostname 127.0.0.1"
      $protoProc = Start-Process -FilePath "cmd.exe" `
        -ArgumentList "/c", $protoCmd `
        -WorkingDirectory $PrototypeDir `
        -WindowStyle Hidden `
        -RedirectStandardOutput $protoLogOut `
        -RedirectStandardError $protoLogErr `
        -PassThru

      if (-not (Wait-HttpReady -Url "http://127.0.0.1:3000" -TimeoutSec 75)) {
        throw "App Prototype v2 did not respond on http://127.0.0.1:3000 within 75s. Check $protoLogErr"
      }
      $listen3000 = Get-ListeningPid -Port 3000
      $pids3000 = @($protoProc.Id)
      if ($listen3000 -and ($listen3000 -ne $protoProc.Id)) { $pids3000 += $listen3000 }
      Set-Content -Path $protoPidFile -Value ($pids3000 -join "`n") -Encoding ASCII
      $protoStatus = "RUNNING (PID $($pids3000 -join ', '))"
      Write-Host "      App Prototype v2 ready at http://127.0.0.1:3000 ($protoStatus)." -ForegroundColor Green
    }
  }
}

Write-Host ""
Write-Host "=== Stack Ready ===" -ForegroundColor Green
Write-Host "  PostgreSQL 18     : localhost:5439 (container artfct-card-intel-pg18)"
Write-Host "  Card-Intel Admin  : http://localhost:3100"
Write-Host "  Pipeline Worker   : $workerStatus"
if (-not $SkipPrototype) {
  Write-Host "  App Prototype v2  : http://127.0.0.1:3000 ($protoStatus)"
}
Write-Host "  Logs & PIDs       : $RunDir"
Write-Host "  Stop command      : .\services\card-intel\stop-stack.cmd"

if ($OpenBrowser) {
  Start-Process "http://localhost:3100"
  if (-not $SkipPrototype -and $protoStatus -like "RUNNING*") {
    Start-Process "http://127.0.0.1:3000"
  }
}
