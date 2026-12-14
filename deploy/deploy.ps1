<#
.SYNOPSIS
  ARTFCT Card-Intel Standalone Deployment Script (Windows PowerShell 5.1 / 7+)

.DESCRIPTION
  Supports two independent deployment modes strictly isolated inside `services/card-intel`:
    -Mode docker : Full containerized production stack via `deploy/docker-compose.prod.yml`
                   (PostgreSQL 18 + Migrator + Next.js standalone Web + Python Worker).
    -Mode native : PostgreSQL 18 via Docker + native Node.js Web (:3100) & Python Worker
                   processes managed with PID/log files in `deploy/.run/`.

.EXAMPLE
  .\deploy.ps1 -Action init
  .\deploy.ps1 -Action up -Mode docker
  .\deploy.ps1 -Action up -Mode native
  .\deploy.ps1 -Action backup
  .\deploy.ps1 -Action status -Mode docker
#>
[CmdletBinding()]
param(
  [ValidateSet("init", "up", "update", "migrate", "backup", "restore", "status", "logs", "down", "help")]
  [string]$Action = "help",

  [ValidateSet("docker", "native")]
  [string]$Mode = "docker",

  [switch]$NoBuild,
  [switch]$Force,
  [string]$Service = "",
  [string]$BackupFile = "",
  [string]$BackupDir = ""
)

$ErrorActionPreference = "Stop"

$DeployDir      = $PSScriptRoot
$ServiceRoot    = (Resolve-Path (Join-Path $DeployDir "..")).Path
$ComposeProd    = Join-Path $DeployDir "docker-compose.prod.yml"
$ComposePgOnly  = Join-Path $ServiceRoot "docker-compose.yml"
$EnvProdFile    = Join-Path $DeployDir ".env.prod"
$EnvExampleFile = Join-Path $DeployDir ".env.prod.example"
$WebDir         = Join-Path $ServiceRoot "web"
$RunDir         = Join-Path $DeployDir ".run"
$DefaultBakDir  = Join-Path $DeployDir ".backups"

function Write-Info([string]$Msg) { Write-Host "[card-intel-deploy] $Msg" -ForegroundColor Cyan }
function Write-Ok([string]$Msg)   { Write-Host "[card-intel-deploy] $Msg" -ForegroundColor Green }
function Write-Warn([string]$Msg) { Write-Warning "[card-intel-deploy] $Msg" }

function New-RandomHex([int]$ByteCount) {
  $bytes = New-Object byte[] $ByteCount
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try {
    $rng.GetBytes($bytes)
  } finally {
    $rng.Dispose()
  }
  return ([System.BitConverter]::ToString($bytes).Replace("-", "").ToLowerInvariant())
}

function Read-EnvMap([string]$Path) {
  $map = @{}
  if (-not (Test-Path $Path)) { return $map }
  foreach ($rawLine in (Get-Content -Path $Path -Encoding UTF8)) {
    $line = $rawLine.Trim()
    if ([string]::IsNullOrWhiteSpace($line) -or $line.StartsWith("#")) { continue }
    $eq = $line.IndexOf("=")
    if ($eq -le 0) { continue }
    $k = $line.Substring(0, $eq).Trim()
    $v = $line.Substring($eq + 1).Trim()
    if (($v.StartsWith('"') -and $v.EndsWith('"')) -or ($v.StartsWith("'") -and $v.EndsWith("'"))) {
      $v = $v.Substring(1, $v.Length - 2)
    }
    if ($k) { $map[$k] = $v }
  }
  return $map
}

function Assert-DockerReady {
  docker info --format "{{.ServerVersion}}" *> $null
  if ($LASTEXITCODE -ne 0) {
    throw "Docker daemon is not running or not reachable. Start Docker Desktop / Docker Engine first."
  }
  docker compose version *> $null
  if ($LASTEXITCODE -ne 0) {
    throw "Docker Compose v2 plugin is required."
  }
}

function Assert-ProdEnvReady {
  if (-not (Test-Path $EnvProdFile)) {
    throw "Missing '$EnvProdFile'. Run '.\deploy.ps1 -Action init' first."
  }
  $content = Get-Content -Path $EnvProdFile -Raw -Encoding UTF8
  if ($content -match "REPLACE_WITH_") {
    throw "'$EnvProdFile' still contains placeholder values (REPLACE_WITH_*). Update them before deploying."
  }
  return (Read-EnvMap -Path $EnvProdFile)
}

function Invoke-Compose([string[]]$ComposeArgs) {
  & docker compose --env-file $EnvProdFile -f $ComposeProd @ComposeArgs
  if ($LASTEXITCODE -ne 0) {
    throw "docker compose failed (exit=$LASTEXITCODE): $($ComposeArgs -join ' ')"
  }
}

function Wait-HttpHealthy([string]$Url, [int]$TimeoutSec = 90) {
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  Write-Info "Waiting for $Url ..."
  while ((Get-Date) -lt $deadline) {
    try {
      $resp = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 4 -ErrorAction Stop
      if ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 400) {
        Write-Ok "Healthy: $Url (HTTP $($resp.StatusCode))"
        return
      }
    } catch {
      # keep waiting
    }
    Start-Sleep -Seconds 2
  }
  throw "Timed out waiting for $Url within ${TimeoutSec}s."
}

function Get-ListeningPid([int]$Port) {
  $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($conn) { return [int]$conn.OwningProcess }
  return $null
}

function Stop-PidFile([string]$PidFile, [string]$Label) {
  if (-not (Test-Path $PidFile)) { return }
  $rawPids = Get-Content -Path $PidFile -ErrorAction SilentlyContinue
  foreach ($line in $rawPids) {
    $trimmed = $line.Trim()
    if ($trimmed -match '^\d+$') {
      $pidNum = [int]$trimmed
      $proc = Get-Process -Id $pidNum -ErrorAction SilentlyContinue
      if ($proc) {
        Write-Info "Stopping $Label (PID $pidNum)..."
        Stop-Process -Id $pidNum -Force -ErrorAction SilentlyContinue
      }
    }
  }
  Remove-Item -Path $PidFile -Force -ErrorAction SilentlyContinue
}

function Invoke-Init {
  if ((Test-Path $EnvProdFile) -and (-not $Force)) {
    Write-Warn "'$EnvProdFile' already exists. Pass -Force to overwrite."
    return
  }
  if (-not (Test-Path $EnvExampleFile)) {
    throw "Missing template '$EnvExampleFile'."
  }

  $pgPass     = New-RandomHex 20
  $adminPass  = New-RandomHex 12
  $sessSecret = New-RandomHex 32
  $masterKey  = New-RandomHex 32

  $txt = Get-Content -Path $EnvExampleFile -Raw -Encoding UTF8
  $txt = $txt.Replace("REPLACE_WITH_STRONG_PG_PASSWORD", $pgPass)
  $txt = $txt.Replace("REPLACE_WITH_STRONG_ADMIN_PASSWORD", $adminPass)
  $txt = $txt.Replace("REPLACE_WITH_64_HEX_RANDOM_SESSION_SECRET", $sessSecret)
  $txt = $txt.Replace("REPLACE_WITH_64_HEX_RANDOM_MASTER_KEY", $masterKey)

  [System.IO.File]::WriteAllText($EnvProdFile, $txt, (New-Object System.Text.UTF8Encoding($false)))
  Write-Ok "Generated '$EnvProdFile' with strong random credentials (not printed to console)."
  Write-Info "Review '$EnvProdFile' if you need custom ports, then run '.\deploy.ps1 -Action up -Mode $Mode'."
}

function Get-PgContainerName([hashtable]$EnvMap) {
  if ($Mode -eq "native") {
    return "artfct-card-intel-pg18"
  }
  $proj = if ($EnvMap.ContainsKey("COMPOSE_PROJECT_NAME") -and -not [string]::IsNullOrWhiteSpace($EnvMap["COMPOSE_PROJECT_NAME"])) {
    $EnvMap["COMPOSE_PROJECT_NAME"].Trim()
  } else {
    "artfct-card-intel-prod"
  }
  return "$proj-pg18"
}

function Invoke-Backup([hashtable]$EnvMap) {
  Assert-DockerReady
  $targetDir = if ([string]::IsNullOrWhiteSpace($BackupDir)) { $DefaultBakDir } else { $BackupDir }
  New-Item -ItemType Directory -Path $targetDir -Force | Out-Null
  $ts = (Get-Date).ToString("yyyyMMdd_HHmmss")
  $dumpPath = Join-Path $targetDir "card-intel-$ts.dump"
  $pgUser = if ($EnvMap.ContainsKey("CARD_INTEL_PG_USER")) { $EnvMap["CARD_INTEL_PG_USER"] } else { "artfct_card_intel" }
  $pgDb   = if ($EnvMap.ContainsKey("CARD_INTEL_PG_DB"))   { $EnvMap["CARD_INTEL_PG_DB"] }   else { "artfct_card_intel" }
  $pgContainer = Get-PgContainerName -EnvMap $EnvMap

  Write-Info "Dumping 6 isolated schemas from $pgContainer to '$dumpPath'..."
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = "docker"
  $psi.Arguments = "exec $pgContainer pg_dump -U $pgUser -d $pgDb --format=custom --compress=6 -n catalog -n price_engine -n grading_intel -n ocr_ops -n telemetry -n admin_ops"
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.UseShellExecute = $false
  $proc = [System.Diagnostics.Process]::Start($psi)
  $fs = [System.IO.File]::Create($dumpPath)
  try {
    $proc.StandardOutput.BaseStream.CopyTo($fs)
  } finally {
    $fs.Dispose()
  }
  $stderrText = $proc.StandardError.ReadToEnd()
  $proc.WaitForExit()
  if ($proc.ExitCode -ne 0) {
    Remove-Item -Path $dumpPath -Force -ErrorAction SilentlyContinue
    throw "pg_dump failed (exit=$($proc.ExitCode)): $stderrText"
  }

  $hash = (Get-FileHash -Path $dumpPath -Algorithm SHA256).Hash.ToLowerInvariant()
  Set-Content -Path "$dumpPath.sha256" -Value "$hash  $(Split-Path -Leaf $dumpPath)" -Encoding ASCII
  $sizeMb = [Math]::Round((Get-Item $dumpPath).Length / 1MB, 2)
  Write-Ok "Backup complete: $dumpPath (${sizeMb} MB, sha256=$($hash.Substring(0,12))...)"
}

function Invoke-NativeUp([hashtable]$EnvMap, [bool]$SkipBuild) {
  Assert-DockerReady
  New-Item -ItemType Directory -Path $RunDir -Force | Out-Null

  $pgPort  = if ($EnvMap.ContainsKey("CARD_INTEL_PG_PORT"))  { $EnvMap["CARD_INTEL_PG_PORT"] }  else { "5439" }
  $webPort = if ($EnvMap.ContainsKey("CARD_INTEL_WEB_PORT")) { [int]$EnvMap["CARD_INTEL_WEB_PORT"] } else { 3100 }
  $dbUrl   = $EnvMap["CARD_INTEL_DATABASE_URL"]

  Write-Info "[1/4] Starting PostgreSQL 18 container (port $pgPort)..."
  & docker compose --env-file $EnvProdFile -f $ComposePgOnly up -d
  if ($LASTEXITCODE -ne 0) { throw "Failed to start PostgreSQL 18 container." }

  Write-Info "[2/4] Ensuring Python dependencies & applying idempotent migrations..."
  $pyReq = Join-Path $ServiceRoot "requirements.txt"
  & python -m pip install --quiet -r $pyReq
  if ($LASTEXITCODE -ne 0) { throw "Failed to install Python dependencies from $pyReq." }
  & python -u (Join-Path $ServiceRoot "scripts\apply_migrations.py") --database-url $dbUrl --wait-sec 60
  if ($LASTEXITCODE -ne 0) { throw "Schema migrations failed." }

  # Sync non-empty prod env vars into web/.env.local if absent, or use process env
  $webEnvLocal = Join-Path $WebDir ".env.local"
  if (-not (Test-Path $webEnvLocal)) {
    Copy-Item -Path $EnvProdFile -Destination $webEnvLocal
    Write-Info "Copied .env.prod -> web/.env.local for native Next.js runtime."
  }

  if (-not $SkipBuild) {
    Write-Info "[3/4] Installing Node dependencies & building Next.js production bundle..."
    Push-Location $WebDir
    try {
      & pnpm install --frozen-lockfile
      if ($LASTEXITCODE -ne 0) { throw "pnpm install failed." }
      & pnpm build
      if ($LASTEXITCODE -ne 0) { throw "pnpm build failed." }
    } finally {
      Pop-Location
    }
  } else {
    Write-Info "[3/4] Skipping pnpm build (-NoBuild)."
  }

  Write-Info "[4/4] Starting native Card-Intel Web (:$webPort) & Python Worker..."
  $webPidFile    = Join-Path $RunDir "web.pid"
  $workerPidFile = Join-Path $RunDir "worker.pid"
  Stop-PidFile -PidFile $webPidFile -Label "Card-Intel Web"
  Stop-PidFile -PidFile $workerPidFile -Label "Card-Intel Worker"

  # Prefer Next.js standalone server if available; ensure static/public assets are mirrored
  $standaloneServer = Join-Path $WebDir ".next\standalone\server.js"
  if (Test-Path $standaloneServer) {
    $standaloneDir = Split-Path -Parent $standaloneServer
    $targetStatic = Join-Path $standaloneDir ".next\static"
    $targetPublic = Join-Path $standaloneDir "public"
    if (Test-Path (Join-Path $WebDir ".next\static")) {
      New-Item -ItemType Directory -Path (Split-Path -Parent $targetStatic) -Force | Out-Null
      Copy-Item -Path (Join-Path $WebDir ".next\static") -Destination $targetStatic -Recurse -Force
    }
    if (Test-Path (Join-Path $WebDir "public")) {
      Copy-Item -Path (Join-Path $WebDir "public") -Destination $targetPublic -Recurse -Force
    }
    if (Test-Path $webEnvLocal) {
      Copy-Item -Path $webEnvLocal -Destination (Join-Path $standaloneDir ".env.local") -Force
    }
    $webCmd = "set PORT=$webPort&& set HOSTNAME=0.0.0.0&& set NODE_ENV=production&& node server.js"
    $webWorkDir = $standaloneDir
  } else {
    $webCmd = "pnpm start"
    $webWorkDir = $WebDir
  }

  $webProc = Start-Process -FilePath "cmd.exe" `
    -ArgumentList "/c", $webCmd `
    -WorkingDirectory $webWorkDir `
    -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $RunDir "web.log") `
    -RedirectStandardError (Join-Path $RunDir "web.err.log") `
    -PassThru

  Wait-HttpHealthy -Url "http://127.0.0.1:$webPort/api/v1/sets?limit=1" -TimeoutSec 75
  $listenPid = Get-ListeningPid -Port $webPort
  $webPids = @($webProc.Id)
  if ($listenPid -and ($listenPid -ne $webProc.Id)) { $webPids += $listenPid }
  Set-Content -Path $webPidFile -Value ($webPids -join "`n") -Encoding ASCII

  $env:PYTHONUTF8 = "1"
  $env:CARD_INTEL_DATABASE_URL = $dbUrl
  $workerProc = Start-Process -FilePath "python" `
    -ArgumentList "-u", "-m", "worker.main" `
    -WorkingDirectory $ServiceRoot `
    -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $RunDir "worker.log") `
    -RedirectStandardError (Join-Path $RunDir "worker.err.log") `
    -PassThru
  Start-Sleep -Seconds 2
  if ($workerProc.HasExited) {
    throw "Card-Intel Worker exited early (code $($workerProc.ExitCode)). Check $(Join-Path $RunDir 'worker.err.log')."
  }
  Set-Content -Path $workerPidFile -Value "$($workerProc.Id)" -Encoding ASCII

  Write-Ok "Native deployment ready:"
  Write-Host "  Admin Console : http://localhost:$webPort/login"
  Write-Host "  API Base URL  : http://localhost:$webPort/api/v1"
  Write-Host "  Worker PID    : $($workerProc.Id)"
}

function Sync-PgContainerPassword([hashtable]$EnvMap) {
  $pgContainer = Get-PgContainerName -EnvMap $EnvMap
  Write-Info "Ensuring PostgreSQL 18 container ($pgContainer) is healthy & credentials are in sync..."
  Invoke-Compose @("up", "-d", "card-intel-pg")
  $deadline = (Get-Date).AddSeconds(60)
  $ready = $false
  while ((Get-Date) -lt $deadline) {
    docker exec $pgContainer sh -c 'pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB"' *> $null
    if ($LASTEXITCODE -eq 0) {
      $ready = $true
      break
    }
    Start-Sleep -Seconds 2
  }
  if (-not $ready) {
    throw "PostgreSQL container '$pgContainer' did not become ready within 60s."
  }
  $sql = "SELECT format('ALTER USER %I WITH PASSWORD %L', :'u', :'p') \gexec"
  $sql | docker exec -i $pgContainer sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v u="$POSTGRES_USER" -v p="$POSTGRES_PASSWORD" -q' *> $null
  if ($LASTEXITCODE -ne 0) {
    Write-Warn "Unable to reconcile PostgreSQL password inside $pgContainer (will continue)."
  }
}

switch ($Action) {
  "init" {
    Invoke-Init
  }
  "up" {
    $envMap = Assert-ProdEnvReady
    if ($Mode -eq "docker") {
      Assert-DockerReady
      $webPort = if ($envMap.ContainsKey("CARD_INTEL_WEB_PORT")) { $envMap["CARD_INTEL_WEB_PORT"] } else { "3100" }
      Write-Info "Starting full containerized stack (PG18 + Migrator + Web + Worker)..."
      Sync-PgContainerPassword -EnvMap $envMap
      if ($NoBuild) {
        Invoke-Compose @("up", "-d", "--remove-orphans")
      } else {
        Invoke-Compose @("up", "-d", "--build", "--remove-orphans")
      }
      Wait-HttpHealthy -Url "http://127.0.0.1:$webPort/api/v1/sets?limit=1" -TimeoutSec 90
      Invoke-Compose @("ps")
      Write-Ok "Container deployment ready: http://localhost:$webPort/login"
    } else {
      Invoke-NativeUp -EnvMap $envMap -SkipBuild ([bool]$NoBuild)
    }
  }
  "update" {
    $envMap = Assert-ProdEnvReady
    if ($Mode -eq "docker") {
      Assert-DockerReady
      $webPort = if ($envMap.ContainsKey("CARD_INTEL_WEB_PORT")) { $envMap["CARD_INTEL_WEB_PORT"] } else { "3100" }
      Write-Info "Rebuilding Web & Worker images and applying pending migrations..."
      Invoke-Compose @("build", "card-intel-web", "card-intel-worker")
      Invoke-Compose @("run", "--rm", "card-intel-migrator")
      Invoke-Compose @("up", "-d", "--no-deps", "--force-recreate", "card-intel-web", "card-intel-worker")
      Wait-HttpHealthy -Url "http://127.0.0.1:$webPort/api/v1/sets?limit=1" -TimeoutSec 90
      Invoke-Compose @("ps")
    } else {
      Invoke-NativeUp -EnvMap $envMap -SkipBuild $false
    }
  }
  "migrate" {
    $envMap = Assert-ProdEnvReady
    Assert-DockerReady
    if ($Mode -eq "docker") {
      Invoke-Compose @("up", "-d", "card-intel-pg")
      Invoke-Compose @("run", "--rm", "card-intel-migrator")
    } else {
      & python -u (Join-Path $ServiceRoot "scripts\apply_migrations.py") --database-url $envMap["CARD_INTEL_DATABASE_URL"] --wait-sec 60
      if ($LASTEXITCODE -ne 0) { throw "Migrations failed." }
    }
  }
  "backup" {
    $envMap = Assert-ProdEnvReady
    Invoke-Backup -EnvMap $envMap
  }
  "restore" {
    if ([string]::IsNullOrWhiteSpace($BackupFile) -or (-not (Test-Path $BackupFile))) {
      throw "Specify a valid backup file via -BackupFile <path\to\backup.dump>"
    }
    $envMap = Assert-ProdEnvReady
    Assert-DockerReady
    $pgUser = if ($envMap.ContainsKey("CARD_INTEL_PG_USER")) { $envMap["CARD_INTEL_PG_USER"] } else { "artfct_card_intel" }
    $pgDb   = if ($envMap.ContainsKey("CARD_INTEL_PG_DB"))   { $envMap["CARD_INTEL_PG_DB"] }   else { "artfct_card_intel" }

    if (Test-Path "$BackupFile.sha256") {
      $expected = ((Get-Content -Path "$BackupFile.sha256" -First 1) -split '\s+')[0].ToLowerInvariant()
      $actual   = (Get-FileHash -Path $BackupFile -Algorithm SHA256).Hash.ToLowerInvariant()
      if ($expected -ne $actual) { throw "SHA-256 checksum mismatch for $BackupFile!" }
      Write-Ok "Backup SHA-256 verified."
    }
    if (-not $Force) {
      $ans = Read-Host "Type RESTORE to overwrite 6 Card-Intel schemas in $pgDb"
      if ($ans -ne "RESTORE") { throw "Restore cancelled." }
    }
    if ($Mode -eq "docker") {
      Invoke-Compose @("stop", "card-intel-web", "card-intel-worker")
    } else {
      Stop-PidFile -PidFile (Join-Path $RunDir "web.pid") -Label "Card-Intel Web"
      Stop-PidFile -PidFile (Join-Path $RunDir "worker.pid") -Label "Card-Intel Worker"
    }
    $pgContainer = Get-PgContainerName -EnvMap $envMap
    Write-Info "Restoring $BackupFile into $pgContainer ..."
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = "docker"
    $psi.Arguments = "exec -i $pgContainer pg_restore -U $pgUser -d $pgDb --clean --if-exists --no-owner --no-privileges"
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardError = $true
    $psi.UseShellExecute = $false
    $proc = [System.Diagnostics.Process]::Start($psi)
    $fs = [System.IO.File]::OpenRead($BackupFile)
    try {
      $fs.CopyTo($proc.StandardInput.BaseStream)
      $proc.StandardInput.Close()
    } finally {
      $fs.Dispose()
    }
    $err = $proc.StandardError.ReadToEnd()
    $proc.WaitForExit()
    if ($proc.ExitCode -ne 0) { throw "pg_restore failed (exit=$($proc.ExitCode)): $err" }
    Write-Ok "Database restore completed. Restarting services..."
    if ($Mode -eq "docker") {
      Invoke-Compose @("up", "-d", "card-intel-web", "card-intel-worker")
    } else {
      Invoke-NativeUp -EnvMap $envMap -SkipBuild $true
    }
  }
  "status" {
    $envMap = Assert-ProdEnvReady
    $webPort = if ($envMap.ContainsKey("CARD_INTEL_WEB_PORT")) { [int]$envMap["CARD_INTEL_WEB_PORT"] } else { 3100 }
    if ($Mode -eq "docker") {
      Assert-DockerReady
      Invoke-Compose @("ps")
    } else {
      $webPid = Get-ListeningPid -Port $webPort
      Write-Info "Native Web :$webPort PID = $(if ($webPid) { $webPid } else { 'STOPPED' })"
      if (Test-Path (Join-Path $RunDir "worker.pid")) {
        $wp = (Get-Content -Path (Join-Path $RunDir "worker.pid") -First 1).Trim()
        $alive = [bool](Get-Process -Id ([int]$wp) -ErrorAction SilentlyContinue)
        Write-Info "Native Worker PID = $wp ($(if ($alive) { 'RUNNING' } else { 'STOPPED' }))"
      } else {
        Write-Info "Native Worker = STOPPED"
      }
    }
    try {
      $resp = Invoke-WebRequest -Uri "http://127.0.0.1:$webPort/api/v1/sets?limit=1" -UseBasicParsing -TimeoutSec 4
      Write-Ok "HTTP /api/v1/sets?limit=1 -> $($resp.StatusCode)"
    } catch {
      Write-Warn "HTTP /api/v1/sets?limit=1 unreachable on port $webPort"
    }
  }
  "logs" {
    if ($Mode -eq "docker") {
      Assert-DockerReady
      Assert-ProdEnvReady | Out-Null
      if ([string]::IsNullOrWhiteSpace($Service)) {
        Invoke-Compose @("logs", "-f", "--tail=100")
      } else {
        Invoke-Compose @("logs", "-f", "--tail=150", $Service)
      }
    } else {
      $logFile = if ($Service -eq "worker") { Join-Path $RunDir "worker.log" } else { Join-Path $RunDir "web.log" }
      if (-not (Test-Path $logFile)) { throw "Log file not found: $logFile" }
      Get-Content -Path $logFile -Tail 100 -Wait
    }
  }
  "down" {
    if ($Mode -eq "docker") {
      Assert-DockerReady
      Assert-ProdEnvReady | Out-Null
      Invoke-Compose @("down")
      Write-Ok "Docker containers stopped (data volumes preserved)."
    } else {
      Stop-PidFile -PidFile (Join-Path $RunDir "web.pid") -Label "Card-Intel Web"
      Stop-PidFile -PidFile (Join-Path $RunDir "worker.pid") -Label "Card-Intel Worker"
      & docker compose -f $ComposePgOnly stop
      Write-Ok "Native services & PG18 container stopped (data volumes preserved)."
    }
  }
  default {
    Write-Host @"
ARTFCT Card-Intel Standalone Deployment Script (Windows PowerShell)
Usage: .\deploy.ps1 -Action <action> [-Mode docker|native] [options]

Actions:
  init      Generate deploy\.env.prod with strong random secrets
  up        Preflight, run PG18 migrations, build & start Web (:3100) + Worker
  update    Rebuild & rolling-restart Web + Worker with pending migrations
  migrate   Run idempotent PG18 migrations (0001..NNNN)
  backup    Dump 6 isolated schemas (.dump + .sha256)
  restore   Verify & restore backup (-BackupFile <path>)
  status    Check service status & HTTP health probe
  logs      Tail logs (-Service card-intel-web | card-intel-worker | worker)
  down      Stop services while preserving data volumes
"@
  }
}
