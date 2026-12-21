# Swap the engine jar of the installed desktop app (scripted form of the
# in-app tray entry). Stops a running shell, then relaunches the app with
# --swap-jar: the shell verifies sha256, stops the engine gracefully, swaps
# the jar (backup kept under engine\backup), restarts the engine and waits
# for /api/health. The data root is never touched.
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File swap-engine-jar.ps1 `
#     -JarPath <stand-assembly-*.jar> -HomePath <dataRoot> -Port <port> [-ExpectSha256 <hex>]
#
# Rollback: run this script again with the newest jar from engine\backup
# (see rollback-engine-jar.ps1). ASCII only.
param(
  [Parameter(Mandatory = $true)][string]$JarPath,
  [Parameter(Mandatory = $true)][string]$HomePath,
  [Parameter(Mandatory = $true)][int]$Port,
  [string]$ExpectSha256 = "",
  [string]$InstallDir = "$env:LOCALAPPDATA\Stand Desktop"
)
$ErrorActionPreference = "Stop"

$exe = Join-Path $InstallDir "stand-desktop.exe"
if (-not (Test-Path $exe)) { throw "desktop app not found: $exe" }
if (-not (Test-Path $JarPath)) { throw "jar not found: $JarPath" }

# 1) write the sidecar digest next to the jar (swap refuses without one)
$sha = (Get-FileHash $JarPath -Algorithm SHA256).Hash.ToLower()
Set-Content -Encoding Ascii "$JarPath.sha256" ("$sha  " + (Split-Path -Leaf $JarPath))
Write-Output ("jar: " + $JarPath)
Write-Output ("sha256: " + $sha)

# 2) stop a running shell launched from this install dir (engine survives;
#    the swap instance below shuts it down gracefully before replacing the jar)
$mine = Get-Process -Name "stand-desktop" -ErrorAction SilentlyContinue |
  Where-Object { $_.Path -and ($_.Path -eq $exe) }
if ($mine) {
  Write-Output ("stopping running shell (pid " + (($mine | ForEach-Object Id) -join ",") + ")")
  $mine | Stop-Process -Force
  Start-Sleep -Seconds 2
}

# 3) relaunch the app with the swap request
$swapArgs = "--home `"$HomePath`" --port $Port --swap-jar `"$JarPath`""
if ($ExpectSha256 -ne "") { $swapArgs += " --expect-sha256 $ExpectSha256" }
Write-Output ("launching: stand-desktop.exe " + $swapArgs)
Start-Process -FilePath $exe -ArgumentList $swapArgs | Out-Null

# 4) wait for /api/health and report the engine version
$deadline = (Get-Date).AddSeconds(150)
$version = ""
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Seconds 2
  try {
    $h = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 2
    if ($h.status -eq "ok" -or $h.phase -eq "ready") { $version = $h.version; break }
  } catch {}
}
if ($version -eq "") {
  Write-Output "engine did not report ready within 150s - check <home>\logs\desktop-shell.log"
  exit 1
}
Write-Output ("engine version now: " + $version)
Write-Output ("backup dir: " + (Join-Path $InstallDir "engine\backup"))
Write-Output ("shell log: " + (Join-Path $HomePath "logs\desktop-shell.log"))
