# Roll the engine jar back: takes the newest backup from engine\backup and
# runs the same swap flow (sha256 of the backup is re-verified from its
# .sha256 sidecar). The data root is never touched. ASCII only.
param(
  [Parameter(Mandatory = $true)][string]$HomePath,
  [Parameter(Mandatory = $true)][int]$Port,
  [string]$InstallDir = "$env:LOCALAPPDATA\Stand Desktop"
)
$ErrorActionPreference = "Stop"

$bdir = Join-Path $InstallDir "engine\backup"
$jar = Get-ChildItem $bdir -Filter "*.prev-*" -File -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -notlike "*.sha256" } |
  Sort-Object Name -Descending | Select-Object -First 1
if (-not $jar) { throw "no backup jar in $bdir" }
Write-Output ("rolling back to: " + $jar.FullName)
& (Join-Path $PSScriptRoot "swap-engine-jar.ps1") -JarPath $jar.FullName -HomePath $HomePath -Port $Port -InstallDir $InstallDir
