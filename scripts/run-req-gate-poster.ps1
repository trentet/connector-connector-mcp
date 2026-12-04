<#
  cc req-gate status poster - watchdog (REQ-G003.AC9, REQ-G004.AC5). Run as a persistent Scheduled Task (scripts\install-req-gate-poster.ps1).
  Loops forever: runs `node scripts\status-poster.mjs --home <home>` from the pinned copy of main, restarts it 10 s after it exits,
  and logs each child PID with its start time. While the poster runs it waits for it in slices of 30 s (an exit wakes it at once) and,
  after each slice, asks scripts\poster-health.mjs for the verdict on the poster's heartbeat (<home>\heartbeat.json). On a hung verdict
  (exit code 3) it logs why, checks that the process with that PID still has the start time it recorded, ends that PID and its own
  children and restarts the poster like after any exit. It never selects a process by name, port or window.
#>
param([string]$Home_ = "C:\ProgramData\HELM\cc-req-gate")
$ErrorActionPreference = "Continue"
$pinned = Join-Path $Home_ "pinned"
$logDir = Join-Path $Home_ "logs"
if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }
$logPath = Join-Path $logDir "watchdog.log"
function Write-Log($m) { for ($i = 0; $i -lt 5; $i++) { try { Add-Content -Path $logPath -Value "$(Get-Date -Format o) $m" -ErrorAction Stop; return } catch { Start-Sleep -Milliseconds 500 } } }
$poster = Join-Path $pinned "scripts\status-poster.mjs"
$health = Join-Path $pinned "scripts\poster-health.mjs"
$sliceSec = 30
if (-not (Test-Path $poster)) { Write-Log "not installed: $poster missing (run scripts\install-req-gate-poster.ps1)"; throw "not installed: $poster" }
Write-Log "watchdog started pid $PID"
while ($true) {
    $proc = Start-Process -FilePath "node" -ArgumentList "`"$poster`"", "--home", "`"$Home_`"" -WorkingDirectory $pinned -RedirectStandardOutput (Join-Path $logDir "poster-stdout.log") -RedirectStandardError (Join-Path $logDir "poster-stderr.log") -PassThru -WindowStyle Hidden
    $started = $proc.StartTime
    $startedIso = $started.ToUniversalTime().ToString("o")
    Write-Log "poster started pid $($proc.Id) at $($proc.StartTime.ToString('o'))"
    while (-not $proc.WaitForExit($sliceSec * 1000)) {
        if (-not (Test-Path $health)) { continue }
        $verdict = & node $health --home $Home_ --pid $($proc.Id) --started $startedIso 2>&1 | Out-String
        if ($LASTEXITCODE -eq 3) {
            Write-Log "poster hung (pid $($proc.Id) started $startedIso): $($verdict.Trim()) - ending it and its children"
            $still = Get-Process -Id $proc.Id -ErrorAction SilentlyContinue
            if ($still -and $still.StartTime -eq $started) {
                & taskkill.exe /PID $($proc.Id) /T /F | Out-Null
                $proc.WaitForExit(15000) | Out-Null
            } else {
                Write-Log "pid $($proc.Id) no longer has start time $startedIso - left alone"
            }
            break
        }
    }
    Write-Log "poster exited (pid $($proc.Id)) - restarting in 10s"
    Start-Sleep -Seconds 10
}
