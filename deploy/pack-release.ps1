<#
.SYNOPSIS
  Package `services/card-intel` into a clean, foolproof one-click installer ZIP
  for Windows (double-click .cmd) and Linux/macOS (bash install.sh),
  strictly free of local secrets, node_modules, .next, OCR logs, and DB dumps.

.EXAMPLE
  .\pack-release.ps1
  .\pack-release.ps1 -OutDir D:\releases
#>
[CmdletBinding()]
param(
  [string]$OutDir = "",
  [string]$VersionTag = ""
)

$ErrorActionPreference = "Stop"

$DeployDir   = $PSScriptRoot
$ServiceRoot = (Resolve-Path (Join-Path $DeployDir "..")).Path
$TargetDir   = if ([string]::IsNullOrWhiteSpace($OutDir)) { Join-Path $DeployDir "dist" } else { $OutDir }
New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null

$ts          = (Get-Date).ToString("yyyyMMdd_HHmmss")
$suffix      = if ([string]::IsNullOrWhiteSpace($VersionTag)) { $ts } else { "$VersionTag-$ts" }
$stageRoot   = Join-Path ([System.IO.Path]::GetTempPath()) "artfct-card-intel-stage-$ts"
$stagePkg    = Join-Path $stageRoot "artfct-card-intel"
$zipName     = "artfct-card-intel-installer-$suffix.zip"
$zipPath     = Join-Path $TargetDir $zipName

$excludeDirs = @(
  "node_modules", ".next", "__pycache__", ".venv", ".pytest_cache",
  ".run", ".media-cache", ".ocr-log-images", ".db-ops", ".dropin",
  ".staging", ".failed-payloads", ".backups", "dist", ".git"
)
$excludeFiles = @(
  ".env", ".env.local", ".env.prod", ".env.prod.bak.*",
  "*.log", "*.dump", "*.sha256", "*.zip", "*.pyc", "*.tsbuildinfo"
)

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$utf8Bom   = New-Object System.Text.UTF8Encoding($true)

function Write-LfUtf8([string]$Path, [string]$Text) {
  $normalized = $Text.Replace("`r`n", "`n").Replace("`r", "`n")
  [System.IO.File]::WriteAllText($Path, $normalized, $utf8NoBom)
}

function Write-CrlfUtf8Bom([string]$Path, [string]$Text) {
  $normalized = $Text.Replace("`r`n", "`n").Replace("`r", "`n").Replace("`n", "`r`n")
  [System.IO.File]::WriteAllText($Path, $normalized, $utf8Bom)
}

function Write-CmdLauncher([string]$Path, [string]$Title, [string]$ActionName) {
  $cmd = @(
    "@echo off",
    "setlocal",
    "chcp 65001 >nul",
    "title ARTFCT Card-Intel - $Title",
    "powershell -NoProfile -ExecutionPolicy Bypass -File ""%~dp0deploy\quick-install.ps1"" -Action $ActionName -PauseOnExit",
    "exit /b %ERRORLEVEL%"
  ) -join "`r`n"
  [System.IO.File]::WriteAllText($Path, $cmd + "`r`n", $utf8NoBom)
}

function Compress-CrossPlatformZip([string]$RootFolder, [string]$DestinationZip) {
  Add-Type -AssemblyName System.IO.Compression
  Add-Type -AssemblyName System.IO.Compression.FileSystem

  if (Test-Path $DestinationZip) {
    Remove-Item -Path $DestinationZip -Force
  }

  $parentDir = (Resolve-Path (Split-Path -Parent $RootFolder)).Path
  $zipStream = [System.IO.File]::Open($DestinationZip, [System.IO.FileMode]::Create)
  try {
    $archive = New-Object System.IO.Compression.ZipArchive(
      $zipStream,
      [System.IO.Compression.ZipArchiveMode]::Create,
      $false,
      [System.Text.Encoding]::UTF8
    )
    try {
      $allFiles = Get-ChildItem -Path $RootFolder -Recurse -File -Force | Sort-Object FullName
      foreach ($f in $allFiles) {
        $rel = $f.FullName.Substring($parentDir.Length).TrimStart('\', '/').Replace('\', '/')
        $entry = $archive.CreateEntry($rel, [System.IO.Compression.CompressionLevel]::Optimal)
        # Set Unix executable mode bits (0755) for .sh scripts so Linux unzip preserves +x
        if ($rel.EndsWith(".sh")) {
          $entry.ExternalAttributes = (0x81ED -shl 16)
        }
        $inStream = [System.IO.File]::OpenRead($f.FullName)
        $outStream = $entry.Open()
        try {
          $inStream.CopyTo($outStream)
        } finally {
          $outStream.Dispose()
          $inStream.Dispose()
        }
      }
    } finally {
      $archive.Dispose()
    }
  } finally {
    $zipStream.Dispose()
  }
}

Write-Host "[pack-release] Staging clean release copy of services/card-intel..." -ForegroundColor Cyan
New-Item -ItemType Directory -Path $stagePkg -Force | Out-Null

try {
  $roboArgs = @(
    $ServiceRoot,
    $stagePkg,
    "/E",
    "/NFL", "/NDL", "/NJH", "/NJS", "/NP",
    "/XD"
  ) + $excludeDirs + @("/XF") + $excludeFiles

  & robocopy @roboArgs | Out-Null
  # Robocopy exit codes 0-7 indicate success
  if ($LASTEXITCODE -gt 7) {
    throw "robocopy failed with exit code $LASTEXITCODE"
  }

  # 1. Inject foolproof root-level entrypoints & Chinese install manual
  Write-Host "[pack-release] Generating root-level foolproof installers & guide..." -ForegroundColor Cyan
  $guideSrc = Join-Path $stagePkg "deploy\INSTALL_GUIDE.md"
  if (-not (Test-Path $guideSrc)) {
    throw "Missing deploy/INSTALL_GUIDE.md in staged package."
  }
  Copy-Item -Path $guideSrc -Destination (Join-Path $stagePkg "安装部署说明.md") -Force

  $installShSrc = Join-Path $stagePkg "deploy\install.sh"
  if (-not (Test-Path $installShSrc)) {
    throw "Missing deploy/install.sh in staged package."
  }
  Copy-Item -Path $installShSrc -Destination (Join-Path $stagePkg "install.sh") -Force

  Write-CmdLauncher -Path (Join-Path $stagePkg "双击一键安装.cmd") -Title "One-Click Install" -ActionName "install"
  Write-CmdLauncher -Path (Join-Path $stagePkg "一键启动.cmd")       -Title "Start Services"    -ActionName "start"
  Write-CmdLauncher -Path (Join-Path $stagePkg "一键停止.cmd")       -Title "Stop Services"     -ActionName "stop"
  Write-CmdLauncher -Path (Join-Path $stagePkg "查看运行状态.cmd")   -Title "Status Check"      -ActionName "status"
  Write-CmdLauncher -Path (Join-Path $stagePkg "一键备份数据库.cmd") -Title "Database Backup"   -ActionName "backup"

  # 2. Normalize script encodings & line endings (LF for .sh, UTF-8 BOM CRLF for .ps1)
  foreach ($shFile in (Get-ChildItem -Path $stagePkg -Recurse -Filter "*.sh" -File)) {
    $raw = [System.IO.File]::ReadAllText($shFile.FullName, $utf8NoBom)
    Write-LfUtf8 -Path $shFile.FullName -Text $raw
  }
  foreach ($psFile in (Get-ChildItem -Path $stagePkg -Recurse -Filter "*.ps1" -File)) {
    $raw = Get-Content -Path $psFile.FullName -Raw -Encoding UTF8
    Write-CrlfUtf8Bom -Path $psFile.FullName -Text $raw
  }

  # 3. Security & purity double-check: guarantee ZERO secret/cache leakage
  $forbiddenRelPaths = @(
    "web\.env.local",
    "deploy\.env.prod",
    ".env",
    ".env.local",
    ".ocr-log-images",
    ".db-ops",
    ".media-cache",
    ".backups",
    "web\node_modules",
    "web\.next"
  )
  foreach ($relPath in $forbiddenRelPaths) {
    $fp = Join-Path $stagePkg $relPath
    if (Test-Path $fp) {
      throw "Security gate blocked packaging: forbidden path leaked into staging -> $relPath"
    }
  }

  $fileCount = (Get-ChildItem -Path $stagePkg -Recurse -File -Force).Count
  Write-Host "[pack-release] Compressing $fileCount clean files to $zipPath (UTF-8, POSIX / paths)..." -ForegroundColor Cyan
  Compress-CrossPlatformZip -RootFolder $stagePkg -DestinationZip $zipPath

  $hash = (Get-FileHash -Path $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
  [System.IO.File]::WriteAllText("$zipPath.sha256", "$hash  $zipName`n", $utf8NoBom)

  $sizeMb = [Math]::Round((Get-Item $zipPath).Length / 1MB, 2)
  Write-Host "[pack-release] Done: $zipPath (${sizeMb} MB, $fileCount files, sha256=$($hash.Substring(0,12))...)" -ForegroundColor Green
  Write-Host "[pack-release] Windows: 解压后双击「双击一键安装.cmd」" -ForegroundColor Green
  Write-Host "[pack-release] Linux/macOS: unzip $zipName && cd artfct-card-intel && bash install.sh" -ForegroundColor Green
} finally {
  if (Test-Path $stageRoot) {
    Remove-Item -Path $stageRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
}
