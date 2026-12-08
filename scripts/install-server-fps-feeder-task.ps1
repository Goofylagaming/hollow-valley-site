# Installs the Server FPS feeder as an at-startup task on the game host.
# Copy scripts/server-fps-feeder.js to $FeederDir first, and install the
# ServerFps UE4SS mod (scripts/ue4ss/ServerFps). Run only with the owner's OK.
param(
  [string]$FeederDir = 'C:\HollowValley\ServerFps',
  [string]$TaskName = 'Hollow Valley Server FPS Feeder'
)

$ErrorActionPreference = 'Stop'
$feeder = Join-Path $FeederDir 'server-fps-feeder.js'
$launcher = Join-Path $FeederDir 'start-server-fps-feeder.cmd'
if (-not (Test-Path $feeder)) { throw "Feeder not found: $feeder" }
if (-not [Environment]::GetEnvironmentVariable('PRESENCE_FEED_TOKEN', 'Machine')) {
  throw 'Machine-level PRESENCE_FEED_TOKEN is not configured.'
}

# cmd.exe redirection keeps node output in the log (PowerShell *>> did not, see PR #402).
$launcherContent = @"
@echo off
set PRESENCE_FEED_URL=https://hollow-valley-automation.onrender.com/api/presence-feed/snapshot
cd /d "$FeederDir"
node "$feeder" >> "$FeederDir\server-fps-feeder.log" 2>&1
"@
Set-Content -Path $launcher -Value $launcherContent -Encoding ASCII

$action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c `"$launcher`""
$trigger = New-ScheduledTaskTrigger -AtStartup
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName
Write-Host "Installed and started '$TaskName'. Log: $FeederDir\server-fps-feeder.log"
