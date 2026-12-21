# Stage runtime + engine jar and build the NSIS installer (desktop app).
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File build-desktop-installer.ps1 -JarPath <stand-assembly-*.jar>
# Optional: -SkipRuntimeStage (reuse an existing src-tauri/bundle/runtime)
# ASCII only.
param(
  [Parameter(Mandatory = $true)][string]$JarPath,
  [switch]$SkipRuntimeStage
)
$ErrorActionPreference = "Stop"

$desktopDir = Split-Path -Parent $PSScriptRoot
$bundle = Join-Path $desktopDir "src-tauri\bundle"
$engineDir = Join-Path $bundle "engine"
$runtimeDir = Join-Path $bundle "runtime"

# 1) stage the engine jar (read-only copy of the source; sidecar sha256 added)
if (-not (Test-Path $JarPath)) { throw "jar not found: $JarPath" }
$jarName = Split-Path -Leaf $JarPath
if ($jarName -notlike "stand-assembly-*.jar") { throw "jar must be named stand-assembly-*.jar (got: $jarName)" }
New-Item -ItemType Directory -Force $engineDir | Out-Null
Remove-Item -Force (Join-Path $engineDir "stand-assembly-*.jar*") -ErrorAction SilentlyContinue
Copy-Item $JarPath (Join-Path $engineDir $jarName) -Force
$jarSha = (Get-FileHash (Join-Path $engineDir $jarName) -Algorithm SHA256).Hash.ToLower()
Set-Content -Encoding Ascii (Join-Path $engineDir "$jarName.sha256") ("$jarSha  $jarName")
Write-Output ("staged engine jar: " + $jarName + " sha256: " + $jarSha)

# 2) stage the jlink runtime (JDK 21; frozen module list + java.sql, see desktop/README.md)
if (-not (Test-Path (Join-Path $runtimeDir "bin\java.exe"))) {
  if ($SkipRuntimeStage) { throw "runtime staging requested skip but no runtime present at $runtimeDir" }
  $jdkCandidates = @("C:\Program Files\Eclipse Adoptium\jdk-21.0.13.10002-hotspot", (Get-Item env:JAVA_HOME -ErrorAction SilentlyContinue).Value)
  $jdk = $jdkCandidates | Where-Object { $_ -and (Test-Path (Join-Path $_ "bin\jlink.exe")) } | Select-Object -First 1
  if (-not $jdk) { throw "no JDK 21 with jlink found (set JAVA_HOME)" }
  $mods = "java.base,java.desktop,java.logging,java.management,java.naming,java.net.http,java.sql,jdk.crypto.ec,jdk.unsupported"
  & (Join-Path $jdk "bin\jlink.exe") --add-modules $mods --strip-debug --no-man-pages --no-header-files --compress zip-6 --output $runtimeDir
  if ($LASTEXITCODE -ne 0) { throw "jlink failed ($LASTEXITCODE)" }
  Write-Output "staged runtime: $runtimeDir"
} else {
  Write-Output "runtime already staged: $runtimeDir"
}

# 3) build (Tauri CLI prepares NSIS into the user dir; no global install, no UAC)
$env:TAURI_BUNDLER_TOOLS_GITHUB_MIRROR = "https://gh-proxy.com"
Push-Location $desktopDir
try {
  npm run tauri build
  $code = $LASTEXITCODE
} finally {
  Pop-Location
}
if ($code -ne 0) { throw "tauri build failed ($code)" }

$exe = Get-Item (Join-Path $desktopDir "src-tauri\target\release\bundle\nsis\Stand Desktop_0.1.0_x64-setup.exe")
$exeSha = (Get-FileHash $exe.FullName -Algorithm SHA256).Hash.ToLower()
Write-Output ("installer: " + $exe.FullName)
Write-Output ("installer size: " + $exe.Length)
Write-Output ("installer sha256: " + $exeSha)
Write-Output ("engine jar: " + $jarName + " sha256: " + $jarSha)
