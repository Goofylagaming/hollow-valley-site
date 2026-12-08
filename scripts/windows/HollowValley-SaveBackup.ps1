# Hollow Valley game save backup (roadmap #41).
# Copies the game's player data and save files into
# C:\HollowValley\Backups\Saves\<yyyyMMdd-HHmmss>\ and writes a manifest.
# Read-only on the game folder: it never stops, starts or edits the game.
# Run every 2 hours by the "Hollow Valley Save Backup" scheduled task
# (Install-HollowValley-SaveBackup.ps1) or on demand from the console.
#
# Keeps every backup from the last 48 hours plus the newest backup of each day
# for 14 days. Anything older is deleted, oldest first, and only inside the
# Saves backup folder.
[CmdletBinding()]
param(
    [ValidateSet('C:\HollowValley\TheIsleServer\TheIsle\Saved')]
    [string]$SavedDir = 'C:\HollowValley\TheIsleServer\TheIsle\Saved',
    [ValidateSet('C:\HollowValley\Backups\Saves')]
    [string]$BackupRoot = 'C:\HollowValley\Backups\Saves',
    [ValidateRange(1, 168)]
    [int]$KeepHours = 48,
    [ValidateRange(1, 90)]
    [int]$KeepDays = 14,
    [switch]$SkipSave
)

$ErrorActionPreference = 'Stop'
$SaveScript = 'C:\HollowValley\Scripts\AutoSave-HollowValley.ps1'
$LogFile = 'C:\HollowValley\Logs\save-backup.log'
$StatusFile = Join-Path $BackupRoot 'latest.json'
$Folders = @('PlayerData', 'SaveGames')

function Write-Log([string]$Text) {
    try { Add-Content -LiteralPath $LogFile -Value ('[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Text) } catch {}
}
function Write-Status([hashtable]$Status) {
    $Status.at = (Get-Date).ToUniversalTime().ToString('o')
    $json = ConvertTo-Json -InputObject $Status -Depth 4 -Compress
    [System.IO.File]::WriteAllText($StatusFile, $json, [Text.UTF8Encoding]::new($false))
}

# One backup at a time.
$mutex = [System.Threading.Mutex]::new($false, 'Global\HollowValleySaveBackup')
if (-not $mutex.WaitOne(0)) { Write-Log 'Another backup is running; skipped.'; exit 0 }
try {
    New-Item -ItemType Directory -Force -Path $BackupRoot | Out-Null

    # Ask The Isle to save first so the copy is as fresh as possible.
    if (-not $SkipSave -and (Test-Path -LiteralPath $SaveScript) -and @(Get-Process -Name 'TheIsleServer-Win64-Shipping' -ErrorAction SilentlyContinue).Count -eq 1) {
        & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $SaveScript | Out-Null
        if ($LASTEXITCODE -ne 0) { Write-Log 'World save was not confirmed; backing up the last saved files anyway.' }
        Start-Sleep -Seconds 15
    }

    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $target = Join-Path $BackupRoot $stamp
    New-Item -ItemType Directory -Path $target | Out-Null
    $files = 0
    $bytes = 0
    foreach ($name in $Folders) {
        $source = Join-Path $SavedDir $name
        if (-not (Test-Path -LiteralPath $source)) { continue }
        # /E all subfolders, /R:2 /W:2 short retries for files the game is writing, no deletes.
        $null = & robocopy.exe $source (Join-Path $target $name) /E /R:2 /W:2 /NP /NFL /NDL /NJH /NJS
        if ($LASTEXITCODE -ge 8) { throw "Copy of $name failed (robocopy code $LASTEXITCODE)." }
        $items = @(Get-ChildItem -LiteralPath (Join-Path $target $name) -Recurse -File -ErrorAction SilentlyContinue)
        $files += $items.Count
        $bytes += ($items | Measure-Object -Property Length -Sum).Sum
    }
    if ($files -eq 0) { throw 'No save files were found to back up.' }
    $manifest = @{ stamp = $stamp; files = $files; bytes = [int64]$bytes; folders = $Folders }
    [System.IO.File]::WriteAllText((Join-Path $target 'manifest.json'), (ConvertTo-Json $manifest -Compress), [Text.UTF8Encoding]::new($false))

    # Retention: keep everything newer than KeepHours, then one per day for KeepDays.
    $now = Get-Date
    $kept = @{}
    $removed = 0
    $all = Get-ChildItem -LiteralPath $BackupRoot -Directory | Where-Object { $_.Name -match '^\d{8}-\d{6}$' } | Sort-Object Name -Descending
    foreach ($dir in $all) {
        $when = [datetime]::ParseExact($dir.Name, 'yyyyMMdd-HHmmss', [Globalization.CultureInfo]::InvariantCulture)
        $age = $now - $when
        $day = $dir.Name.Substring(0, 8)
        if ($age.TotalHours -le $KeepHours) { $kept[$day] = $true; continue }
        if ($age.TotalDays -le $KeepDays -and -not $kept.ContainsKey($day)) { $kept[$day] = $true; continue }
        $full = $dir.FullName
        if (-not $full.StartsWith($BackupRoot + '\', [StringComparison]::OrdinalIgnoreCase)) { continue }
        Remove-Item -LiteralPath $full -Recurse -Force
        $removed++
    }

    $count = @(Get-ChildItem -LiteralPath $BackupRoot -Directory | Where-Object { $_.Name -match '^\d{8}-\d{6}$' }).Count
    Write-Status @{ ok = $true; latest = $stamp; files = $files; bytes = [int64]$bytes; count = $count; removed = $removed; message = "Backed up $files files." }
    Write-Log "Backup $stamp ok: $files files, $bytes bytes, $removed old backup(s) removed."
} catch {
    $msg = [string]$_.Exception.Message
    try { Write-Status @{ ok = $false; message = $msg } } catch {}
    Write-Log "Backup failed: $msg"
    exit 1
} finally {
    $mutex.ReleaseMutex()
}
