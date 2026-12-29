<#
.SYNOPSIS
  pi-kot Windows installer - installs a self-contained bundle (app + prod deps + Node.js)
  from GitHub Releases into %USERPROFILE%\.pi-kot\app and adds pi-kot.cmd to user PATH.

.EXAMPLE
  irm https://github.com/keemzin/pi-kot/releases/latest/download/install.ps1 | iex

.EXAMPLE
  & ([scriptblock]::Create((irm https://github.com/keemzin/pi-kot/releases/latest/download/install.ps1))) -Uninstall
#>
param(
  [string]$Version = "",
  [switch]$NoModifyPath,
  [switch]$Uninstall
)

$ErrorActionPreference = "Stop"
# Disable PowerShell 5.1 progress bar (dramatically speeds up downloads and extraction)
$ProgressPreference = "SilentlyContinue"

$Repo = if ($env:PIKOT_REPO) { $env:PIKOT_REPO } else { "keemzin/pi-kot" }
$BaseDir = if ($env:PIKOT_HOME) { $env:PIKOT_HOME } else { Join-Path $env:USERPROFILE ".pi-kot" }
$InstallRoot = Join-Path $BaseDir "app"
$BinDir = if ($env:PIKOT_BIN_DIR) { $env:PIKOT_BIN_DIR } else { Join-Path $env:LOCALAPPDATA "pi-kot\bin" }
$BinPath = Join-Path $BinDir "pi-kot.cmd"

function Write-ErrAndExit {
  param([string]$Message)
  Write-Error "pi-kot install error: $Message"
  exit 1
}

function Invoke-Uninstall {
  $removed = $false
  if (Test-Path -LiteralPath $InstallRoot) {
    Remove-Item -LiteralPath $InstallRoot -Recurse -Force
    $removed = $true
  }
  if (Test-Path -LiteralPath $BinPath) {
    Remove-Item -LiteralPath $BinPath -Force
    $removed = $true
  }

  if ($removed) {
    Write-Host "Uninstalled pi-kot from $InstallRoot and $BinPath."
  } else {
    Write-Host "pi-kot does not appear to be installed at $InstallRoot."
  }
  Write-Host "User data was preserved in:"
  Write-Host "  $BaseDir (sessions, workspaces)"
  Write-Host "  $(Join-Path $env:USERPROFILE '.pi') (agent config, auth, extensions)"
  Write-Host "To remove all pi-kot data too, run: Remove-Item -Recurse -Force `"$BaseDir`""
}

function Get-TargetArch {
  $raw = $env:PROCESSOR_ARCHITECTURE
  try {
    $ri = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture
    if ($ri) { $raw = $ri.ToString() }
  } catch { }

  switch ($raw.ToUpperInvariant()) {
    "AMD64" { return "x64" }
    "X64"   { return "x64" }
    "ARM64" { return "arm64" }
    default { Write-ErrAndExit "unsupported architecture: $raw (supported: x64, arm64)" }
  }
}

function Resolve-ReleaseTag {
  param([string]$Requested)
  if ($Requested) {
    if ($Requested.StartsWith("v")) { return $Requested }
    return "v$Requested"
  }

  $latestUrl = "https://github.com/$Repo/releases/latest"
  try {
    $req = [System.Net.HttpWebRequest]::Create($latestUrl)
    $req.Method = "HEAD"
    $req.AllowAutoRedirect = $true
    $resp = $req.GetResponse()
    $finalUri = $resp.ResponseUri.AbsoluteUri
    $resp.Close()
    $tag = ($finalUri.TrimEnd("/") -split "/")[-1]
    if ($tag.StartsWith("v")) { return $tag }
  } catch { }

  # Fallback to GitHub REST API if HEAD redirect fails
  $api = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases/latest" -Headers @{ "User-Agent" = "pi-kot-installer" }
  if ($api.tag_name) { return $api.tag_name }
  Write-ErrAndExit "could not determine latest release tag from $latestUrl"
}

function Assert-Checksum {
  param(
    [string]$FilePath,
    [string]$ArchiveName,
    [string]$ChecksumsPath
  )
  $expected = $null
  foreach ($line in Get-Content -LiteralPath $ChecksumsPath) {
    $parts = ($line.Trim() -split "\s+", 2)
    if ($parts.Length -eq 2) {
      $name = $parts[1].TrimStart("*")
      if ($name -eq $ArchiveName) {
        $expected = $parts[0].ToLowerInvariant()
        break
      }
    }
  }
  if (-not $expected) {
    Write-ErrAndExit "checksum entry not found for $ArchiveName"
  }
  $actual = (Get-FileHash -LiteralPath $FilePath -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actual -ne $expected) {
    Write-ErrAndExit "checksum mismatch for $ArchiveName (expected $expected, got $actual)"
  }
}

function Add-ToUserPath {
  param([string]$Dir)
  $currentUserPath = [Environment]::GetEnvironmentVariable("Path", "User")
  $entries = @()
  if ($currentUserPath) {
    $entries = $currentUserPath.Split(";") | Where-Object { $_ -ne "" }
  }
  $exists = $entries | Where-Object { $_.TrimEnd("\") -ieq $Dir.TrimEnd("\") }
  if (-not $exists) {
    $updated = (@($entries) + $Dir) -join ";"
    [Environment]::SetEnvironmentVariable("Path", $updated, "User")
  }
  if (-not (($env:Path.Split(";") | Where-Object { $_.TrimEnd("\") -ieq $Dir.TrimEnd("\") }))) {
    $env:Path = "$env:Path;$Dir"
  }
}

if ($Uninstall) {
  Invoke-Uninstall
  exit 0
}

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Arch = Get-TargetArch
$Tag = Resolve-ReleaseTag -Requested $Version
$Archive = "pi-kot-$Tag-win32-$Arch.zip"
$BaseUrl = "https://github.com/$Repo/releases/download/$Tag"

$TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("pi-kot-install-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $TmpDir -Force | Out-Null

try {
  $ArchivePath = Join-Path $TmpDir $Archive
  $ChecksumsPath = Join-Path $TmpDir "checksums.txt"

  $CurlExe = Get-Command curl.exe -ErrorAction SilentlyContinue
  Write-Host "Downloading pi-kot $Tag (win32-$Arch)..."
  if ($CurlExe) {
    & $CurlExe.Source -fL --progress-bar "$BaseUrl/$Archive" -o $ArchivePath
    if ($LASTEXITCODE -ne 0) { Write-ErrAndExit "failed to download $BaseUrl/$Archive" }
    & $CurlExe.Source -fsSL "$BaseUrl/checksums.txt" -o $ChecksumsPath
    if ($LASTEXITCODE -ne 0) { Write-ErrAndExit "failed to download $BaseUrl/checksums.txt" }
  } else {
    Invoke-WebRequest -Uri "$BaseUrl/$Archive" -OutFile $ArchivePath -UseBasicParsing
    Invoke-WebRequest -Uri "$BaseUrl/checksums.txt" -OutFile $ChecksumsPath -UseBasicParsing
  }

  Assert-Checksum -FilePath $ArchivePath -ArchiveName $Archive -ChecksumsPath $ChecksumsPath

  New-Item -ItemType Directory -Path $BaseDir -Force | Out-Null
  New-Item -ItemType Directory -Path $BinDir -Force | Out-Null

  $ExtractDir = "$InstallRoot.extract.$PID"
  $NewDir = "$InstallRoot.new.$PID"
  $OldDir = "$InstallRoot.old.$PID"
  if (Test-Path -LiteralPath $ExtractDir) { Remove-Item -LiteralPath $ExtractDir -Recurse -Force }
  if (Test-Path -LiteralPath $NewDir) { Remove-Item -LiteralPath $NewDir -Recurse -Force }
  if (Test-Path -LiteralPath $OldDir) { Remove-Item -LiteralPath $OldDir -Recurse -Force }

  Write-Host "Installing to $InstallRoot..."
  New-Item -ItemType Directory -Path $ExtractDir -Force | Out-Null
  $TarExe = Get-Command tar.exe -ErrorAction SilentlyContinue
  if ($TarExe) {
    & $TarExe.Source -xf $ArchivePath -C $ExtractDir
    if ($LASTEXITCODE -ne 0) { Write-ErrAndExit "failed to extract $Archive" }
  } else {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::ExtractToDirectory($ArchivePath, $ExtractDir)
  }

  $InnerDir = Join-Path $ExtractDir "pi-kot"
  $SourceDir = if (Test-Path -LiteralPath $InnerDir) { $InnerDir } else { $ExtractDir }

  $NodeExe = Join-Path $SourceDir "runtime\node.exe"
  $EntryMjs = Join-Path $SourceDir "bin\pi-kot.mjs"
  if (-not (Test-Path -LiteralPath $NodeExe) -or -not (Test-Path -LiteralPath $EntryMjs)) {
    Remove-Item -LiteralPath $ExtractDir -Recurse -Force -ErrorAction SilentlyContinue
    Write-ErrAndExit "downloaded archive is missing expected runtime\node.exe or bin\pi-kot.mjs"
  }

  Move-Item -LiteralPath $SourceDir -Destination $NewDir
  if (Test-Path -LiteralPath $ExtractDir) {
    Remove-Item -LiteralPath $ExtractDir -Recurse -Force -ErrorAction SilentlyContinue
  }
  if (Test-Path -LiteralPath $InstallRoot) {
    Move-Item -LiteralPath $InstallRoot -Destination $OldDir
  }
  Move-Item -LiteralPath $NewDir -Destination $InstallRoot
  if (Test-Path -LiteralPath $OldDir) {
    Remove-Item -LiteralPath $OldDir -Recurse -Force
  }

  $LauncherContent = "@echo off`r`n`"$InstallRoot\runtime\node.exe`" `"$InstallRoot\bin\pi-kot.mjs`" %*`r`n"
  Set-Content -LiteralPath $BinPath -Value $LauncherContent -Encoding Ascii

  if (-not $NoModifyPath) {
    Add-ToUserPath -Dir $BinDir
  }

  Write-Host ""
  Write-Host "Installed pi-kot $Tag!"
  if ($NoModifyPath) {
    Write-Host "Add $BinDir to your PATH to run 'pi-kot' directly."
  } else {
    Write-Host "Added $BinDir to your User PATH (open a new terminal if 'pi-kot' isn't found yet)."
  }
  Write-Host ""
  Write-Host "Run:"
  Write-Host "  pi-kot"
  Write-Host ""
  Write-Host "Then open http://localhost:3333"
} finally {
  if (Test-Path -LiteralPath $TmpDir) {
    Remove-Item -LiteralPath $TmpDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}
