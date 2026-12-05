param(
  [string]$FeederDir = 'C:\HollowValley\VoiceFeeder',
  [string]$ConfigFile = 'C:\HollowValley\Secrets\voice-feeder.json',
  [string]$TaskName = 'Hollow Valley Voice Position Feeder'
)

# Installs the 1-second voice position feeder as a startup task.
# It does not change the existing player scanner or presence feed.
# The config file holds RCON_PASSWORD and VOICE_FEED_TOKEN (and optionally
# RCON_HOST, RCON_PORT, VOICE_FEED_URL). Keep it in the Secrets folder.

$ErrorActionPreference = 'Stop'

$feeder = Join-Path $FeederDir 'voice-position-feeder.js'
$launcher = Join-Path $FeederDir 'start-voice-position-feeder.ps1'
$logFile = Join-Path $FeederDir 'voice-position-feeder.log'

if (-not (Test-Path $feeder)) { throw "Feeder not found: $feeder (copy scripts\voice-position-feeder.js there first)" }
if (-not (Test-Path $ConfigFile)) { throw "Config not found: $ConfigFile" }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Node.js is not on PATH.' }
if ("$feeder$ConfigFile$FeederDir" -match '\s') { throw 'Feeder, config and folder paths must not contain spaces.' }

$launcherContent = @"
`$ErrorActionPreference = 'Stop'
`$logFile = '$logFile'
`$alreadyRunning = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { `$_.CommandLine -like '*voice-position-feeder.js*' }
if (`$alreadyRunning) {
  Add-Content -Path `$logFile -Value "`$(Get-Date -Format o) Feeder already running; startup task exiting."
  exit 0
}
if ((Test-Path `$logFile) -and (Get-Item `$logFile).Length -gt 5MB) { Move-Item -Force `$logFile "`$logFile.old" }
Set-Location '$FeederDir'
Add-Content -Path `$logFile -Value "`$(Get-Date -Format o) Starting Hollow Valley voice position feeder."
# Run node through cmd so its stderr warnings go straight to the log. In
# Windows PowerShell 5.1 a native stderr line under ErrorActionPreference
# 'Stop' becomes a terminating error that kills the feeder, and *>> writes UTF-16.
`$ErrorActionPreference = 'Continue'
# Paths must not contain spaces (the defaults do not).
cmd.exe /c "node $feeder --config $ConfigFile >> `$logFile 2>&1"
exit `$LASTEXITCODE
"@

Set-Content -Path $launcher -Value $launcherContent -Encoding UTF8

$action = New-ScheduledTaskAction `
  -Execute 'PowerShell.exe' `
  -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$launcher`""
$trigger = New-ScheduledTaskTrigger -AtStartup
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)

Register-ScheduledTask `
  -TaskName $TaskName `
  -Action $action `
  -Trigger $trigger `
  -Principal $principal `
  -Settings $settings `
  -Description 'Sends player positions to Hollow Valley proximity voice about once a second.' `
  -Force | Out-Null

Start-ScheduledTask -TaskName $TaskName
Start-Sleep -Seconds 3

$info = Get-ScheduledTaskInfo -TaskName $TaskName
Write-Host "Installed scheduled task: $TaskName"
Write-Host "Task state: $((Get-ScheduledTask -TaskName $TaskName).State)"
Write-Host "Last result: $($info.LastTaskResult)"
Write-Host "Feeder log: $logFile"
