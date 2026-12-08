# Restores one save backup made by HollowValley-SaveBackup.ps1 (roadmap #41).
# Run by hand on the VPS, as Administrator, ONLY while the game server is
# stopped (disable the watchdog task first so it does not relaunch the game).
# The current files are backed up first, so a restore can itself be undone.
#
#   .\Restore-HollowValleySaves.ps1 -Backup 20261207-141700
[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'High')]
param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^\d{8}-\d{6}$')]
    [string]$Backup
)
$ErrorActionPreference = 'Stop'
$SavedDir = 'C:\HollowValley\TheIsleServer\TheIsle\Saved'
$BackupRoot = 'C:\HollowValley\Backups\Saves'
$source = Join-Path $BackupRoot $Backup
if (-not (Test-Path -LiteralPath (Join-Path $source 'manifest.json'))) { throw "Backup $Backup was not found or is incomplete." }
if (@(Get-Process -Name 'TheIsleServer-Win64-Shipping' -ErrorAction SilentlyContinue).Count -gt 0) {
    throw 'The game server is running. Stop it (and its watchdog) before restoring saves.'
}
# Safety copy of what is there now.
& 'C:\HollowValley\Scripts\HollowValley-SaveBackup.ps1' -SkipSave
if ($LASTEXITCODE -ne 0) { throw 'Could not back up the current saves first; nothing was restored.' }
foreach ($name in @('PlayerData', 'SaveGames')) {
    $from = Join-Path $source $name
    if (-not (Test-Path -LiteralPath $from)) { continue }
    if ($PSCmdlet.ShouldProcess((Join-Path $SavedDir $name), "Replace with backup $Backup")) {
        # /MIR makes the folder match the backup exactly.
        $null = & robocopy.exe $from (Join-Path $SavedDir $name) /MIR /R:2 /W:2 /NP /NFL /NDL /NJH /NJS
        if ($LASTEXITCODE -ge 8) { throw "Restore of $name failed (robocopy code $LASTEXITCODE). The safety backup has the previous files." }
    }
}
Add-Content -LiteralPath 'C:\HollowValley\Logs\save-backup.log' -Value ('[{0}] Restored backup {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Backup)
Write-Host "Restored $Backup. Re-enable the watchdog to start the game again."
