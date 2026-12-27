<#
  Registers the cc server and tunnel watchdogs as AtLogOn Scheduled Tasks for one environment (idempotent; replaces same-named tasks),
  pointing at the DEPLOYED copy's scripts so a redeploy takes effect on the next restart.

    .\scripts\install-tasks.ps1 -Environment test [-Role hub|client] [-Start]

  -Role (REQ-D027, helm-host-kit SI-44): hub (the default) registers the server and tunnel tasks. client registers only the server task, which listens on 127.0.0.1, and removes this environment's tunnel task (REQ-D037).
#>
param([Parameter(Mandatory = $true)][ValidateSet("production", "test")][string]$Environment, [ValidateSet("hub", "client")][string]$Role = "hub", [switch]$Start)
$ErrorActionPreference = "Stop"
$base = Join-Path $env:LOCALAPPDATA "HELM\connector-connector-mcp"
$deploy = Join-Path $base "deploy\$Environment"
$prefix = if ($Environment -eq "production") { "cc-mcp" } else { "cc-mcp-test" }
# REQ-D037: a client runs the authenticated local server (scripts/start.mjs binds 127.0.0.1) and never a public tunnel.
if ($Role -eq "client") {
    if (Get-ScheduledTask -TaskName "$prefix Tunnel" -ErrorAction SilentlyContinue) {
        Stop-ScheduledTask -TaskName "$prefix Tunnel" -ErrorAction SilentlyContinue
        Unregister-ScheduledTask -TaskName "$prefix Tunnel" -Confirm:$false
        Write-Host "Removed '$prefix Tunnel' (client role: local listener only)."
    }
}
$kinds = if ($Role -eq "client") { @("Server") } else { @("Server", "Tunnel") }
foreach ($kind in $kinds) {
        $name = "$prefix $kind"
        if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) {
            Stop-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
            Unregister-ScheduledTask -TaskName $name -Confirm:$false
            Write-Host "Removed '$name' (client role: serves nothing)."
        }
    }
    Write-Host "Client role: no server or tunnel task registered for $Environment."
    return
}
foreach ($kind in "Server", "Tunnel") {
    $script = Join-Path $deploy ("scripts\run-{0}.ps1" -f $kind.ToLower())
    if (-not (Test-Path $script)) { throw "$script not found: deploy first (node scripts\deploy.mjs $Environment)" }
    $name = "$prefix $kind"
    # Started through helm-host-kit's hidden launcher: powershell.exe -WindowStyle Hidden still flashes a console in the logged-on session (E13).
    $hiddenLauncher = 'C:\ProgramData\HELM\tools\host-kit\current\run-hidden.vbs'; if (-not (Test-Path $hiddenLauncher)) { throw "hidden launcher missing: $hiddenLauncher (install helm-host-kit v0.2.0 or newer; engineering standard E13)" }
    $action = New-ScheduledTaskAction -Execute "wscript.exe" -Argument "//B `"$hiddenLauncher`" /wait powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$script`" -Environment $Environment"
    $trigger = New-ScheduledTaskTrigger -AtLogOn
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero)
    Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
    Enable-ScheduledTask -TaskName $name | Out-Null
    Write-Host "Registered '$name' (AtLogOn)."
    if ($Start) { Stop-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue; Start-ScheduledTask -TaskName $name; Write-Host "Started '$name'." }
}
