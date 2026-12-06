param(
  [string]$RestartScript = 'C:\HollowValley\Scripts\HollowValley-AutoRestart.ps1',
  [string]$TaskName = 'Hollow Valley Instant Restart'
)

# Registers the on-demand task behind the owner console's "Restart now" button.
# It has no trigger: it only runs when the management agent starts it, after
# checking nobody is online. It runs the normal restart script with -Immediate,
# which checks the player list again, saves, stops the game process and waits
# for the existing watchdog to relaunch it.

$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $RestartScript)) { throw "Restart script not found: $RestartScript" }
if ((Get-Content -LiteralPath $RestartScript -Raw) -notmatch '\[switch\]\$Immediate') {
  throw 'The restart script on this machine has no -Immediate mode yet. Copy the updated HollowValley-AutoRestart.ps1 first.'
}

$action = New-ScheduledTaskAction `
  -Execute 'PowerShell.exe' `
  -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$RestartScript`" -Immediate"
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 15)

Register-ScheduledTask `
  -TaskName $TaskName `
  -Action $action `
  -Principal $principal `
  -Settings $settings `
  -Description 'Owner console Restart now: saves and restarts The Isle with no warnings, only when nobody is online.' `
  -Force | Out-Null

Write-Host "Registered '$TaskName' (on demand only, no schedule)."
