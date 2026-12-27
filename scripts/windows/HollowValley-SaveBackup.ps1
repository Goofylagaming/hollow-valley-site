# Hollow Valley game save backup (roadmap #41).
# Copies the game's player data and save files into
# C:\HollowValley\Backups\Saves\<yyyyMMdd-HHmmss>\ and writes a manifest.
# Read-only on the game folder: it never stops, starts or edits the game.
# Run every 2 hours by the "Hollow Valley Save Backup" scheduled task
# (Install-HollowValley-SaveBackup.ps1) or on demand from the console.
#
# Each new backup is compared with the one before it. A file that had content and
# is now empty, or starts with nothing but zero bytes (what an interrupted write
# leaves behind), is listed in damaged.json inside the new backup, and the newest backup without such files is reported as lastGood.
# Nothing is repaired automatically: staff decide with Restore-HollowValleySaves.ps1.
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

# True when a file is empty or its first 4 KB are all zero bytes.
function Test-BlankFile([string]$Path) {
    $stream = [System.IO.File]::OpenRead($Path)
    try {
        $buffer = [byte[]]::new(4096)
        $read = $stream.Read($buffer, 0, $buffer.Length)
        for ($i = 0; $i -lt $read; $i++) { if ($buffer[$i] -ne 0) { return $false } }
        return $true
    } finally { $stream.Dispose() }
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

    # Compare with the previous backup.
    $damaged = [System.Collections.Generic.List[object]]::new()
    $previous = Get-ChildItem -LiteralPath $BackupRoot -Directory |
        Where-Object { $_.Name -match '^\d{8}-\d{6}$' -and $_.Name -lt $stamp -and (Test-Path -LiteralPath (Join-Path $_.FullName 'manifest.json')) } |
        Sort-Object Name -Descending | Select-Object -First 1
    if ($previous) {
        foreach ($old in @(Get-ChildItem -LiteralPath $previous.FullName -Recurse -File)) {
            $relative = $old.FullName.Substring($previous.FullName.Length + 1)
            if ($relative -notmatch '^(PlayerData|SaveGames)\\' -or (Test-BlankFile $old.FullName)) { continue }
            $new = Get-Item -LiteralPath (Join-Path $target $relative) -ErrorAction SilentlyContinue
            if ($new -and (Test-BlankFile $new.FullName)) {
                $damaged.Add(@{ file = $relative; before = $old.Length; after = $new.Length })
            }
        }
    }
    if ($damaged.Count -gt 0) {
        [System.IO.File]::WriteAllText((Join-Path $target 'damaged.json'), (ConvertTo-Json -InputObject @($damaged) -Compress), [Text.UTF8Encoding]::new($false))
        Write-Log "Backup $stamp has $($damaged.Count) file(s) that look damaged; see damaged.json."
    }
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
    $lastGood = [string](Get-ChildItem -LiteralPath $BackupRoot -Directory |
        Where-Object { $_.Name -match '^\d{8}-\d{6}$' -and (Test-Path -LiteralPath (Join-Path $_.FullName 'manifest.json')) -and -not (Test-Path -LiteralPath (Join-Path $_.FullName 'damaged.json')) } |
        Sort-Object Name -Descending | Select-Object -First 1 -ExpandProperty Name)
    Write-Status @{ ok = $true; damaged = $damaged.Count; lastGood = $lastGood; latest = $stamp; files = $files; bytes = [int64]$bytes; count = $count; removed = $removed; message = "Backed up $files files." }
    Write-Log "Backup $stamp ok: $files files, $bytes bytes, $removed old backup(s) removed."
} catch {
    $msg = [string]$_.Exception.Message
    try { Write-Status @{ ok = $false; message = $msg } } catch {}
    Write-Log "Backup failed: $msg"
    exit 1
} finally {
    $mutex.ReleaseMutex()
}
