# watchdog-shutdown-stuck.test.ps1 -- verifies the Windows watchdog's
# SHUTDOWN_STUCK escalation (incident 2026-12-16: a zombie JVM stuck in
# shutdown kept appending "engine shutting down" every 30s, so the watchdog
# classified it DEAF forever and never escalated).
#
# Isolated fixture only: temp EngineHome, a random high port (never 6138),
# and a self-spawned java sleeper carrying the temp home in its command line
# (same shape as an own-home engine process). No production root, no
# scheduled task, no production engine touched.
#
# ASCII-only on purpose (PS 5.1 reads BOM-less files as ANSI/GBK).
$ErrorActionPreference = "Stop"

$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..\..")
$WatchdogScript = Join-Path $RepoRoot "src\main\resources\nebflow-watchdog.win.ps1"
if (-not (Test-Path -LiteralPath $WatchdogScript)) {
    throw "Missing watchdog script: $WatchdogScript"
}

$JavaExe = $null
$cmd = Get-Command java.exe -ErrorAction SilentlyContinue
if ($null -ne $cmd) { $JavaExe = $cmd.Source }
if ([string]::IsNullOrEmpty($JavaExe) -and $env:JAVA_HOME) {
    $cand = Join-Path $env:JAVA_HOME "bin\java.exe"
    if (Test-Path -LiteralPath $cand) { $JavaExe = $cand }
}
if ([string]::IsNullOrEmpty($JavaExe) -or -not (Test-Path -LiteralPath $JavaExe)) {
    throw "java.exe not found on PATH/JAVA_HOME - cannot build the fake own-home engine process"
}

$TempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("wd-stuck-test-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $TempRoot | Out-Null

$SleeperJava = Join-Path $TempRoot "Sleeper.java"
Set-Content -Path $SleeperJava -Encoding ASCII -Value @(
    'public class Sleeper {',
    '    public static void main(String[] a) throws Exception {',
    '        Thread.sleep(600000);',
    '    }',
    '}'
)

$spawned = @()
$DummyLauncher = Join-Path $TempRoot "dummy-launcher.cmd"
Set-Content -Path $DummyLauncher -Encoding ASCII -Value "@echo off`r`nexit /b 0`r`n"

function Assert-True([bool]$cond, [string]$msg) {
    if (-not $cond) { throw "ASSERTION FAILED: $msg" }
}

function Start-FakeEngine([string]$homeDir) {
    $p = Start-Process -FilePath $JavaExe -ArgumentList @($SleeperJava, "--home", $homeDir) `
        -WindowStyle Hidden -PassThru
    if ($null -eq $p) { throw "failed to spawn fake engine process" }
    $script:spawned += $p.Id
    # wait up to 10s for the java process to be visible with its command line
    for ($i = 0; $i -lt 20; $i++) {
        try {
            $w = Get-CimInstance Win32_Process -Filter "ProcessId=$($p.Id)" -ErrorAction Stop
            if ($null -ne $w -and $null -ne $w.CommandLine -and $w.CommandLine.IndexOf($homeDir, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
                return $p
            }
        } catch {}
        Start-Sleep -Milliseconds 500
    }
    throw "fake engine pid $($p.Id) never exposed a matching command line"
}

function Stop-Own([int]$pidVal) {
    try { Stop-Process -Id $pidVal -Force -ErrorAction SilentlyContinue } catch {}
    for ($i = 0; $i -lt 20; $i++) {
        if (-not (Get-Process -Id $pidVal -ErrorAction SilentlyContinue)) { return }
        Start-Sleep -Milliseconds 200
    }
}

function New-Fixture([string]$name, [int]$port, [string[]]$logLines) {
    $homeDir = Join-Path $TempRoot $name
    $logsDir = Join-Path $homeDir "logs"
    $guardDir = Join-Path $logsDir "guard"
    New-Item -ItemType Directory -Force -Path $guardDir | Out-Null
    Set-Content -Path (Join-Path $guardDir "wd-fails") -Value "2" -Encoding ASCII
    Set-Content -Path (Join-Path $logsDir "stand.log") -Value $logLines -Encoding UTF8
    return $homeDir
}

try {
    $port = 59971
    $shutdownLog = @(
        "2026-12-16 07:00:46.000 INFO  nebflow.gateway - gateway listening on 0.0.0.0:$port",
        "2026-12-16 07:00:46.100 INFO  nebflow.gateway - stand 2026.12.16-beta.1",
        "2026-12-16 11:13:03.847 INFO  nebflow.gateway - shutting down...",
        "2026-12-16 11:13:21.548 WARN  nebflow.bg-reaper - [bg-reaper] engine shutting down - death-watch scan suppressed"
    )

    # ---- Case 1: shutdown-stuck inside grace window -> WARN only, no kill ----
    $homeGrace = New-Fixture "home-grace" $port $shutdownLog
    $procGrace = Start-FakeEngine $homeGrace
    & powershell -NoProfile -ExecutionPolicy Bypass -File $WatchdogScript `
        -EngineHome $homeGrace -Port $port -Launcher $DummyLauncher -FailThreshold 3 -ProbeTimeoutSec 1 `
        -ShutdownStuckSecs 600 -ShutdownStuckAction terminate
    $rc = $LASTEXITCODE
    Assert-True ($rc -eq 0) "grace turn expected rc=0, got $rc"
    $wlog = Get-Content -LiteralPath (Join-Path $homeGrace "logs\watchdog.log") -Raw -Encoding UTF8
    Assert-True ($wlog -match "SHUTDOWN_STUCK") "grace turn must log SHUTDOWN_STUCK classification"
    Assert-True ($wlog -match "WARN") "grace turn must log a WARN line"
    Assert-True ($wlog -notmatch "ESCALATE") "grace turn must not escalate"
    Assert-True (Test-Path -LiteralPath (Join-Path $homeGrace "logs\guard\wd-shutdown-stuck.json")) "stuck state file must be recorded"
    $alive = Get-Process -Id $procGrace.Id -ErrorAction SilentlyContinue
    Assert-True ($null -ne $alive) "grace turn must leave the process alive"
    Stop-Own $procGrace.Id

    # ---- Case 2: threshold reached -> ESCALATE terminates the verified own-home zombie ----
    $homeKill = New-Fixture "home-kill" ($port + 1) @(
        "2026-12-16 07:00:46.000 INFO  nebflow.gateway - gateway listening on 0.0.0.0:$($port + 1)",
        "2026-12-16 11:13:03.847 INFO  nebflow.gateway - shutting down...",
        "2026-12-16 11:13:21.548 WARN  nebflow.bg-reaper - [bg-reaper] engine shutting down - death-watch scan suppressed"
    )
    $procKill = Start-FakeEngine $homeKill
    & powershell -NoProfile -ExecutionPolicy Bypass -File $WatchdogScript `
        -EngineHome $homeKill -Port ($port + 1) -Launcher $DummyLauncher -FailThreshold 3 -ProbeTimeoutSec 1 `
        -ShutdownStuckSecs 0 -ShutdownStuckAction terminate
    $rcKill = $LASTEXITCODE
    Assert-True ($rcKill -eq 0) "escalate turn expected rc=0, got $rcKill"
    $klog = Get-Content -LiteralPath (Join-Path $homeKill "logs\watchdog.log") -Raw -Encoding UTF8
    Assert-True ($klog -match "ESCALATE") "threshold turn must log ESCALATE"
    Assert-True ($klog -match ("pid=" + $procKill.Id)) "escalate line must name the killed pid"
    $gone = $true
    for ($i = 0; $i -lt 25; $i++) {
        if (Get-Process -Id $procKill.Id -ErrorAction SilentlyContinue) { Start-Sleep -Milliseconds 200 } else { $gone = $true; break }
        $gone = $false
    }
    Assert-True $gone "verified own-home zombie must be terminated after the grace threshold"
    Assert-True (-not (Test-Path -LiteralPath (Join-Path $homeKill "logs\guard\wd-shutdown-stuck.json"))) "stuck state file must be cleared after escalation"

    # ---- Case 3: action=warn -> ALERT every round, never kills ----
    $homeWarn = New-Fixture "home-warn" ($port + 2) @(
        "2026-12-16 07:00:46.000 INFO  nebflow.gateway - gateway listening on 0.0.0.0:$($port + 2)",
        "2026-12-16 11:13:03.847 INFO  nebflow.gateway - shutting down...",
        "2026-12-16 11:13:21.548 WARN  nebflow.bg-reaper - [bg-reaper] engine shutting down - death-watch scan suppressed"
    )
    $procWarn = Start-FakeEngine $homeWarn
    & powershell -NoProfile -ExecutionPolicy Bypass -File $WatchdogScript `
        -EngineHome $homeWarn -Port ($port + 2) -Launcher $DummyLauncher -FailThreshold 3 -ProbeTimeoutSec 1 `
        -ShutdownStuckSecs 0 -ShutdownStuckAction warn
    $rcWarn = $LASTEXITCODE
    Assert-True ($rcWarn -eq 0) "warn turn expected rc=0, got $rcWarn"
    $wlog2 = Get-Content -LiteralPath (Join-Path $homeWarn "logs\watchdog.log") -Raw -Encoding UTF8
    Assert-True ($wlog2 -match "ALERT") "warn action must log ALERT"
    Assert-True ($wlog2 -notmatch "ESCALATE") "warn action must never escalate"
    $aliveWarn = Get-Process -Id $procWarn.Id -ErrorAction SilentlyContinue
    Assert-True ($null -ne $aliveWarn) "warn action must leave the process alive"
    Stop-Own $procWarn.Id

    # ---- Case 4 (negative control): fresh log with no shutdown marker -> DEAF, no kill ----
    $homeDeaf = New-Fixture "home-deaf" ($port + 3) @(
        "2026-12-16 07:00:46.000 INFO  nebflow.gateway - gateway listening on 0.0.0.0:$($port + 3)",
        "2026-12-16 07:00:46.100 INFO  nebflow.gateway - stand 2026.12.16-beta.1",
        "2026-12-16 07:00:50.000 INFO  nebflow.gateway - context window loaded"
    )
    $procDeaf = Start-FakeEngine $homeDeaf
    & powershell -NoProfile -ExecutionPolicy Bypass -File $WatchdogScript `
        -EngineHome $homeDeaf -Port ($port + 3) -Launcher $DummyLauncher -FailThreshold 3 -ProbeTimeoutSec 1
    $rcDeaf = $LASTEXITCODE
    Assert-True ($rcDeaf -eq 0) "negative control expected rc=0, got $rcDeaf"
    $dlog = Get-Content -LiteralPath (Join-Path $homeDeaf "logs\watchdog.log") -Raw -Encoding UTF8
    Assert-True ($dlog -match "DEAF") "fresh-log own-home process without shutdown marker stays DEAF"
    Assert-True ($dlog -notmatch "ESCALATE") "negative control must not escalate"
    $aliveDeaf = Get-Process -Id $procDeaf.Id -ErrorAction SilentlyContinue
    Assert-True ($null -ne $aliveDeaf) "negative control must leave the process alive"
    Assert-True (-not (Test-Path -LiteralPath (Join-Path $homeDeaf "logs\guard\wd-shutdown-stuck.json"))) "negative control must not record stuck state"
    Stop-Own $procDeaf.Id

    Write-Host "PASS: watchdog-shutdown-stuck.test.ps1 (grace / escalate / warn / DEAF negative control)"
} finally {
    foreach ($p in $spawned) { Stop-Own $p }
    Remove-Item -LiteralPath $TempRoot -Recurse -Force -ErrorAction SilentlyContinue
}
