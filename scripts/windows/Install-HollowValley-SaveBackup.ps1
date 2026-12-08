# Registers "Hollow Valley Save Backup": runs HollowValley-SaveBackup.ps1 every
# 2 hours as SYSTEM. Run once on the VPS as Administrator, after copying
# HollowValley-SaveBackup.ps1 to C:\HollowValley\Scripts\. Safe to re-run.
$ErrorActionPreference = 'Stop'
$script = 'C:\HollowValley\Scripts\HollowValley-SaveBackup.ps1'
if (-not (Test-Path -LiteralPath $script)) { throw "Copy HollowValley-SaveBackup.ps1 to $script first." }
New-Item -ItemType Directory -Force -Path 'C:\HollowValley\Backups\Saves' | Out-Null
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$script`""
$trigger = New-ScheduledTaskTrigger -Once -At ((Get-Date).Date.AddMinutes(17)) -RepetitionInterval (New-TimeSpan -Hours 2)
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 30) -StartWhenAvailable
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -RunLevel Highest
Register-ScheduledTask -TaskName 'Hollow Valley Save Backup' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
Write-Host 'Registered "Hollow Valley Save Backup" (every 2 hours). Run it once now with:'
Write-Host '  Start-ScheduledTask -TaskName "Hollow Valley Save Backup"'
