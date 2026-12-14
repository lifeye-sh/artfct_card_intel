<#
.SYNOPSIS
  ARTFCT Card-Intel Windows 傻瓜式一键安装与运维向导

.DESCRIPTION
  面向零命令行基础用户的全自动安装脚本：
  1. 自动检测并按需拉起 Docker Desktop；
  2. 交互式向导（一路回车即用安全默认配置，支持 -Yes 静默一键装）；
  3. 自动检查端口冲突、生成高强度随机密钥写入 deploy\.env.prod（不回显明文）；
  4. 自动构建并启动 PostgreSQL 18 + 自动迁移(0001..0013) + Web(:3100) + Python Worker；
  5. 健康检查通过后自动打开浏览器进入登录页与图文帮助中心。

.EXAMPLE
  .\quick-install.ps1
  .\quick-install.ps1 -Yes
  .\quick-install.ps1 -Action start
  .\quick-install.ps1 -Action stop
  .\quick-install.ps1 -Action status
  .\quick-install.ps1 -Action backup
  .\quick-install.ps1 -Action upgrade
#>
[CmdletBinding()]
param(
  [ValidateSet("install", "start", "stop", "status", "backup", "upgrade", "logs")]
  [string]$Action = "install",

  [switch]$Yes,
  [switch]$Official,
  [switch]$NoBrowser,
  [switch]$PauseOnExit
)

$ErrorActionPreference = "Stop"

try {
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
  [Console]::InputEncoding  = [System.Text.Encoding]::UTF8
} catch {
  # ignore non-interactive host encoding errors
}

$DeployDir      = $PSScriptRoot
$DeployScript   = Join-Path $DeployDir "deploy.ps1"
$EnvProdFile    = Join-Path $DeployDir ".env.prod"
$EnvExampleFile = Join-Path $DeployDir ".env.prod.example"

function Write-Banner {
  Write-Host ""
  Write-Host "=================================================================" -ForegroundColor Cyan
  Write-Host "   ARTFCT Card-Intel 卡库中台 · 傻瓜式一键安装与运维向导" -ForegroundColor Cyan
  Write-Host "   PostgreSQL 18 + 自动迁移 + Web管理台(:3100) + Python Worker" -ForegroundColor DarkCyan
  Write-Host "=================================================================" -ForegroundColor Cyan
  Write-Host ""
}

function Write-Step([string]$Num, [string]$Msg) {
  Write-Host ""
  Write-Host "[$Num] $Msg" -ForegroundColor Yellow
}

function Write-Ok([string]$Msg) {
  Write-Host "  [OK] $Msg" -ForegroundColor Green
}

function Write-Info([string]$Msg) {
  Write-Host "  [INFO] $Msg" -ForegroundColor Cyan
}

function Write-WarnLine([string]$Msg) {
  Write-Host "  [WARN] $Msg" -ForegroundColor DarkYellow
}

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

function Test-PortInUse([int]$Port) {
  try {
    $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    return ($null -ne $conn)
  } catch {
    return $false
  }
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

function Set-EnvValueInText([string]$Text, [string]$Key, [string]$Value) {
  $pattern = "(?m)^" + [regex]::Escape($Key) + "=.*$"
  $replacement = "$Key=$Value"
  if ([regex]::IsMatch($Text, $pattern)) {
    return [regex]::Replace($Text, $pattern, [System.Text.RegularExpressions.MatchEvaluator]{ param($m) $replacement }, 1)
  }
  return ($Text.TrimEnd() + "`n$replacement`n")
}

function Ensure-DockerReady {
  Write-Step "1/4" "检查 Docker 运行环境..."

  $dockerCmd = Get-Command docker -ErrorAction SilentlyContinue
  if (-not $dockerCmd) {
    Write-Host ""
    Write-Host "  [错误] 本机尚未安装 Docker！" -ForegroundColor Red
    Write-Host "  请先安装 Docker Desktop（全程下一步，约 3 分钟）：" -ForegroundColor White
    Write-Host "    下载地址：https://www.docker.com/products/docker-desktop/" -ForegroundColor Cyan
    Write-Host "  安装完成并启动 Docker Desktop 后，重新双击「双击一键安装.cmd」即可。" -ForegroundColor White
    throw "Docker CLI 未安装。"
  }

  docker info --format "{{.ServerVersion}}" *> $null
  if ($LASTEXITCODE -ne 0) {
    Write-WarnLine "检测到 Docker 服务未启动，正在尝试自动拉起 Docker Desktop..."
    $dockerExeCandidates = @(
      (Join-Path $env:ProgramFiles "Docker\Docker\Docker Desktop.exe"),
      (Join-Path $env:LOCALAPPDATA "Docker\Docker Desktop.exe")
    )
    $dockerExe = $dockerExeCandidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
    if ($dockerExe) {
      Start-Process -FilePath $dockerExe | Out-Null
      Write-Info "已启动 Docker Desktop，正在等待引擎就绪（最长 90 秒）..."
      $deadline = (Get-Date).AddSeconds(90)
      $ready = $false
      while ((Get-Date) -lt $deadline) {
        Start-Sleep -Seconds 3
        docker info --format "{{.ServerVersion}}" *> $null
        if ($LASTEXITCODE -eq 0) {
          $ready = $true
          break
        }
      }
      if (-not $ready) {
        throw "等待 Docker Desktop 启动超时，请手动打开 Docker Desktop 待左下角变绿后重试。"
      }
    } else {
      throw "Docker 守护进程未运行。请先手动启动 Docker Desktop / Docker Engine 后重试。"
    }
  }

  docker compose version *> $null
  if ($LASTEXITCODE -ne 0) {
    throw "需要 Docker Compose v2 插件，请更新 Docker Desktop 至最新版本。"
  }

  $ver = (docker info --format "{{.ServerVersion}}").Trim()
  Write-Ok "Docker 引擎已就绪（版本 $ver）"
}

function Resolve-UniqueProjectName([string]$BaseName) {
  $candidate = $BaseName
  for ($i = 1; $i -le 20; $i++) {
    $pgName = "$candidate-pg18"
    $pgVol  = "${candidate}_card_intel_pg18_data"
    $existingId = (docker ps -a --filter "name=^/$pgName$" --format "{{.ID}}" 2>$null | Select-Object -First 1)
    $existingVol = (docker volume ls --filter "name=^${pgVol}$" --format "{{.Name}}" 2>$null | Select-Object -First 1)
    if ([string]::IsNullOrWhiteSpace($existingId) -and [string]::IsNullOrWhiteSpace($existingVol)) {
      return $candidate
    }
    $candidate = "$BaseName-$($i + 1)"
  }
  return $candidate
}

function Invoke-GuidedConfig {
  Write-Step "2/4" "配置安装参数与安全密钥..."

  if (Test-Path $EnvProdFile) {
    $existingMap = Read-EnvMap -Path $EnvProdFile
    $existingContent = Get-Content -Path $EnvProdFile -Raw -Encoding UTF8
    if ($existingContent -notmatch "REPLACE_WITH_") {
      Write-Ok "检测到已有配置文件 deploy\.env.prod（保留现有数据库密码与 AES 主密钥，保护已有加密配置）。"
      if (-not $Yes) {
        $keep = Read-Host "  是否直接沿用现有配置启动/更新服务？[Y/n] (直接回车表示沿用)"
        if ($keep -match '^[Nn]') {
          $bak = "$EnvProdFile.bak." + (Get-Date).ToString("yyyyMMdd_HHmmss")
          Copy-Item -Path $EnvProdFile -Destination $bak -Force
          Write-WarnLine "已将旧配置备份至 $bak，即将重新生成新配置..."
        } else {
          return $existingMap
        }
      } else {
        return $existingMap
      }
    }
  }

  if (-not (Test-Path $EnvExampleFile)) {
    throw "缺少配置模板文件：$EnvExampleFile"
  }

  $webPort = 3100
  $pgPort  = 5439
  $adminUser = "admin"
  $customAdminPass = ""
  $useChinaMirror = (-not [bool]$Official)

  if (Test-PortInUse -Port $webPort) {
    Write-WarnLine "默认 Web 端口 3100 已被其他程序占用，建议改用 3101。"
    if ($Yes) {
      $webPort = 3101
    }
  }
  if (Test-PortInUse -Port $pgPort) {
    Write-WarnLine "默认数据库本地端口 5439 已被占用，建议改用 5440。"
    if ($Yes) {
      $pgPort = 5440
    }
  }

  if (-not $Yes) {
    Write-Host ""
    Write-Host "  提示：以下问题均可直接按【回车键】使用推荐默认值。" -ForegroundColor Gray

    $defaultWebPrompt = if (Test-PortInUse -Port 3100) { "3101" } else { "3100" }
    $inWeb = (Read-Host "  1) Web 管理台访问端口 [默认 $defaultWebPrompt]").Trim()
    if ([string]::IsNullOrWhiteSpace($inWeb)) {
      $webPort = [int]$defaultWebPrompt
    } elseif ($inWeb -match '^\d+$' -and [int]$inWeb -ge 1024 -and [int]$inWeb -le 65535) {
      $webPort = [int]$inWeb
    } else {
      Write-WarnLine "输入端口无效，已使用默认端口 $defaultWebPrompt。"
      $webPort = [int]$defaultWebPrompt
    }

    $defaultPgPrompt = if (Test-PortInUse -Port 5439) { "5440" } else { "5439" }
    $inPg = (Read-Host "  2) PostgreSQL 本地映射端口（仅本机 127.0.0.1 可访问）[默认 $defaultPgPrompt]").Trim()
    if ([string]::IsNullOrWhiteSpace($inPg)) {
      $pgPort = [int]$defaultPgPrompt
    } elseif ($inPg -match '^\d+$' -and [int]$inPg -ge 1024 -and [int]$inPg -le 65535) {
      $pgPort = [int]$inPg
    } else {
      Write-WarnLine "输入端口无效，已使用默认端口 $defaultPgPrompt。"
      $pgPort = [int]$defaultPgPrompt
    }

    $inUser = (Read-Host "  3) 管理后台登录账号 [默认 admin]").Trim()
    if (-not [string]::IsNullOrWhiteSpace($inUser)) {
      $adminUser = $inUser
    }

    Write-Host "  4) 管理后台登录密码（输入时不显示字符；直接回车将自动生成高强度随机密码）" -ForegroundColor White
    $sec = Read-Host -AsSecureString "     请输入密码（留空自动生成）"
    if ($sec -and $sec.Length -gt 0) {
      $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
      try {
        $customAdminPass = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
      } finally {
        [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
      }
    }

    $inMirror = (Read-Host "  5) 是否启用国内镜像源加速构建（中国大陆网络强烈推荐直接回车）[Y/n]").Trim()
    if ($inMirror -match '^[Nn]') {
      $useChinaMirror = $false
    } else {
      $useChinaMirror = $true
    }
  }

  $projectName = Resolve-UniqueProjectName -BaseName "artfct-card-intel-prod"
  if ($projectName -ne "artfct-card-intel-prod") {
    Write-WarnLine "检测到本机已有其他目录运行的 artfct-card-intel-prod 容器，自动分配独立实例名：$projectName"
  }

  $pgPass     = New-RandomHex 20
  $adminPass  = if ([string]::IsNullOrWhiteSpace($customAdminPass)) { New-RandomHex 12 } else { $customAdminPass }
  $sessSecret = New-RandomHex 32
  $masterKey  = New-RandomHex 32

  $txt = Get-Content -Path $EnvExampleFile -Raw -Encoding UTF8
  $txt = $txt.Replace("REPLACE_WITH_STRONG_PG_PASSWORD", $pgPass)
  $txt = $txt.Replace("REPLACE_WITH_STRONG_ADMIN_PASSWORD", $adminPass)
  $txt = $txt.Replace("REPLACE_WITH_64_HEX_RANDOM_SESSION_SECRET", $sessSecret)
  $txt = $txt.Replace("REPLACE_WITH_64_HEX_RANDOM_MASTER_KEY", $masterKey)
  $txt = Set-EnvValueInText -Text $txt -Key "COMPOSE_PROJECT_NAME" -Value "$projectName"
  $txt = Set-EnvValueInText -Text $txt -Key "CARD_INTEL_WEB_PORT" -Value "$webPort"
  $txt = Set-EnvValueInText -Text $txt -Key "CARD_INTEL_PG_PORT" -Value "$pgPort"
  $txt = Set-EnvValueInText -Text $txt -Key "CARD_INTEL_ADMIN_USER" -Value "$adminUser"
  $txt = Set-EnvValueInText -Text $txt -Key "CARD_INTEL_DATABASE_URL" -Value "postgresql://artfct_card_intel:$pgPass@127.0.0.1:$pgPort/artfct_card_intel"

  if ($useChinaMirror) {
    $txt = Set-EnvValueInText -Text $txt -Key "DOCKER_IMAGE_PREFIX" -Value "docker.m.daocloud.io/library/"
    $txt = Set-EnvValueInText -Text $txt -Key "NPM_REGISTRY" -Value "https://registry.npmmirror.com"
    $txt = Set-EnvValueInText -Text $txt -Key "PIP_INDEX_URL" -Value "https://pypi.tuna.tsinghua.edu.cn/simple"
    $txt = Set-EnvValueInText -Text $txt -Key "APT_MIRROR" -Value "mirrors.aliyun.com"
    $txt = Set-EnvValueInText -Text $txt -Key "PGDG_APT_REPO" -Value "https://mirrors.aliyun.com/postgresql/repos/apt"
    Write-Ok "已启用国内镜像加速（Docker: docker.m.daocloud.io / npmmirror / 清华 PyPI / 阿里云 apt & PGDG）。"
  }

  [System.IO.File]::WriteAllText($EnvProdFile, $txt, (New-Object System.Text.UTF8Encoding($false)))
  Write-Ok "已生成高强度生产配置文件：deploy\.env.prod"
  if ([string]::IsNullOrWhiteSpace($customAdminPass)) {
    Write-Info "系统已自动生成随机管理员密码并安全写入 deploy\.env.prod（请用记事本打开查看 CARD_INTEL_ADMIN_PASSWORD）。"
  } else {
    Write-Info "已使用您设置的自定义管理员密码并写入 deploy\.env.prod。"
  }

  return (Read-EnvMap -Path $EnvProdFile)
}

try {
  Write-Banner

  switch ($Action) {
    "install" {
      Ensure-DockerReady
      $envMap = Invoke-GuidedConfig
      $webPort = if ($envMap.ContainsKey("CARD_INTEL_WEB_PORT")) { $envMap["CARD_INTEL_WEB_PORT"] } else { "3100" }
      $adminUser = if ($envMap.ContainsKey("CARD_INTEL_ADMIN_USER")) { $envMap["CARD_INTEL_ADMIN_USER"] } else { "admin" }

      Write-Step "3/4" "构建并启动全套容器（首次构建约需 2~5 分钟，请耐心等待）..."
      & $DeployScript -Action up -Mode docker

      Write-Step "4/4" "安装完成！服务健康检查已通过"
      Write-Host ""
      Write-Host "=================================================================" -ForegroundColor Green
      Write-Host "  ARTFCT Card-Intel 卡库中台已成功上线！" -ForegroundColor Green
      Write-Host "=================================================================" -ForegroundColor Green
      Write-Host "  管理后台登录 : http://localhost:$webPort/login" -ForegroundColor White
      Write-Host "  图文帮助中心 : http://localhost:$webPort/help" -ForegroundColor White
      Write-Host "  对外 API 地址: http://localhost:$webPort/api/v1" -ForegroundColor White
      Write-Host "  登录账号     : $adminUser" -ForegroundColor White
      Write-Host "  初始密码位置 : deploy\.env.prod 中的 CARD_INTEL_ADMIN_PASSWORD" -ForegroundColor Yellow
      Write-Host ""
      Write-Host "  【首次上线推荐动作】" -ForegroundColor Cyan
      Write-Host "   1. 登录后台后，前往「导入导出与灾备 (/migrations)」导入初始卡库备份包或执行异地恢复；" -ForegroundColor Gray
      Write-Host "   2. 前往「API/OSS 配置 (/settings)」与「AI 识卡配置 (/ai-ocr)」加密填入 OSS 与视觉模型密钥；" -ForegroundColor Gray
      Write-Host "   3. 日常开关机直接使用根目录的「一键启动.cmd / 一键停止.cmd / 一键备份数据库.cmd」。" -ForegroundColor Gray
      Write-Host "=================================================================" -ForegroundColor Green
      Write-Host ""

      if (-not $NoBrowser) {
        try {
          Start-Process "http://localhost:$webPort/login" | Out-Null
        } catch {
          # ignore headless environment
        }
      }
    }
    "start" {
      Ensure-DockerReady
      & $DeployScript -Action up -Mode docker -NoBuild
    }
    "stop" {
      Ensure-DockerReady
      & $DeployScript -Action down -Mode docker
    }
    "status" {
      Ensure-DockerReady
      & $DeployScript -Action status -Mode docker
    }
    "backup" {
      Ensure-DockerReady
      & $DeployScript -Action backup
    }
    "upgrade" {
      Ensure-DockerReady
      & $DeployScript -Action update -Mode docker
    }
    "logs" {
      Ensure-DockerReady
      & $DeployScript -Action logs -Mode docker
    }
  }
} catch {
  Write-Host ""
  Write-Host "=================================================================" -ForegroundColor Red
  Write-Host "  [执行失败] $($_.Exception.Message)" -ForegroundColor Red
  Write-Host "  排错提示：请查阅根目录「安装部署说明.md」第 7 节常见问题，或查看上方日志。" -ForegroundColor Yellow
  Write-Host "  网络拉取超时时，可在 deploy\.env.prod 中切换 DOCKER_IMAGE_PREFIX（如 docker.1ms.run/library/）或在 Docker Desktop 中配置代理。" -ForegroundColor Gray
  Write-Host "=================================================================" -ForegroundColor Red
  if ($PauseOnExit) {
    Write-Host ""
    Read-Host "按回车键关闭窗口"
  }
  exit 1
}

if ($PauseOnExit) {
  Write-Host ""
  Read-Host "操作已完成，按回车键关闭窗口"
}
