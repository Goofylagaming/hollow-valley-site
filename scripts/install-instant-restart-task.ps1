param(
  [string]$RestartScript = 'C:\HollowValley\Scripts\HollowValley-InstantRestart.ps1',
  [string]$TaskName = 'Hollow Valley Instant Restart'
)

# Registers the on-demand task behind the owner console's "Restart now" button.
# It has no trigger: it only runs when the management agent starts it, after
# checking nobody is online. It runs HollowValley-InstantRestart.ps1, which
# checks the player list again, runs the verified save, stops the game process
# and waits for the existing watchdog to relaunch it. The 12-hour restart script
# is not touched.

$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $RestartScript)) { throw "Restart script not found: $RestartScript" }

$action = New-ScheduledTaskAction `
  -Execute 'PowerShell.exe' `
  -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$RestartScript`""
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
