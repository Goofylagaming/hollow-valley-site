# Hollow Valley self-slay mod installer
#
# Stages AdminActions v006 and CommandBridge v006.7 so they load at the next
# game-server restart. It does NOT restart the game, edit mods.txt or touch any
# other mod.
#
# Safety:
# - Refuses to change anything unless the live files are exactly the known
#   AdminActions v005 and CommandBridge v006.6 builds (SHA-256 checked).
# - Downloads the new files from a fixed reviewed commit and checks their
#   SHA-256 before writing.
# - Backs up both live files next to them first.
# - -Rollback restores the newest backups made by this script.
#
# Run from an elevated PowerShell on the BinaryLane VPS:
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\Install-HollowValley-SelfSlay.ps1
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\Install-HollowValley-SelfSlay.ps1 -Rollback

[CmdletBinding()]
param(
    [string]$ModsRoot = 'C:\HollowValley\TheIsleServer\TheIsle\Binaries\Win64\ue4ss\Mods',
    [switch]$Rollback,
    [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'
$commit = 'f10f8e716c7309c07c984a56a908c271e7cb5a1a'
$raw = "https://raw.githubusercontent.com/Goofylagaming/hollow-valley-site/$commit"
$backupTag = 'backup-before-selfslay'

$mods = @(
    [pscustomobject]@{
        Name        = 'AdminActions'
        Path        = Join-Path $ModsRoot 'AdminActions\Scripts\main.lua'
        LiveVersion = 'v005'
        LiveSha     = '4AB1099E6967B5B3D9BA5B1758FFF0C21F58D66C7A765D57E6C72BEFD89B34D9'
        NewVersion  = 'v006'
        NewSha      = '1ED7244B93AA8B8626C2930CE4A2F3D16B78825C7B5EC2165BBA485EB92674AC'
        Url         = "$raw/server-mods/AdminActions/Scripts/main.lua"
    },
    [pscustomobject]@{
        Name        = 'CommandBridge'
        Path        = Join-Path $ModsRoot 'CommandBridge\Scripts\main.lua'
        LiveVersion = 'v006.6'
        LiveSha     = '511C0FCA793D225B7666192FDD58B57B8D462BF2E6EFC288714AD7361D4FC427'
        NewVersion  = 'v006.7'
        NewSha      = 'DE8D16A4CFC613F4B39628922609F455D4241FF6E9C274EEA4048BF6835DA5D0'
        Url         = "$raw/server-mods/CommandBridge/Scripts/main.lua"
    }
)

function Get-Sha([string]$Path) {
    (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToUpperInvariant()
}

foreach ($mod in $mods) {
    if (-not (Test-Path -LiteralPath $mod.Path)) {
        throw "$($mod.Name) not found at $($mod.Path). Pass -ModsRoot with the live ue4ss\Mods folder."
    }
}

if ($Rollback) {
    foreach ($mod in $mods) {
        $backup = Get-ChildItem -LiteralPath (Split-Path -Parent $mod.Path) -Filter "main.lua.$backupTag-*" -File |
            Sort-Object Name -Descending | Select-Object -First 1
        if (-not $backup) { throw "No $backupTag backup found for $($mod.Name). Nothing was changed." }
    }
    foreach ($mod in $mods) {
        $backup = Get-ChildItem -LiteralPath (Split-Path -Parent $mod.Path) -Filter "main.lua.$backupTag-*" -File |
            Sort-Object Name -Descending | Select-Object -First 1
        Copy-Item -LiteralPath $backup.FullName -Destination $mod.Path -Force
        Write-Host "$($mod.Name): restored $($backup.Name) (SHA-256 $(Get-Sha $mod.Path))"
    }
    Write-Host 'Rollback done. The restored versions load at the next game-server restart.'
    return
}

# 1. Live files must be the exact known builds, or already the new builds.
$toInstall = @()
foreach ($mod in $mods) {
    $sha = Get-Sha $mod.Path
    if ($sha -eq $mod.NewSha) {
        Write-Host "$($mod.Name): already $($mod.NewVersion). Skipping."
    } elseif ($sha -eq $mod.LiveSha) {
        Write-Host "$($mod.Name): live file is $($mod.LiveVersion) as expected."
        $toInstall += $mod
    } else {
        Write-Host "$($mod.Name): live file SHA-256 is $sha"
        Write-Host "  expected $($mod.LiveVersion) $($mod.LiveSha)"
        throw "$($mod.Name) on this server differs from the repository copy. Nothing was changed. Send this output to Claude before going further."
    }
}

if ($CheckOnly -or $toInstall.Count -eq 0) {
    Write-Host 'Check finished. Nothing was changed.'
    return
}

# 2. Download the new builds and verify them before touching live files.
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$staging = Join-Path $env:TEMP "hv-selfslay-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
New-Item -ItemType Directory -Path $staging | Out-Null
foreach ($mod in $toInstall) {
    $target = Join-Path $staging "$($mod.Name).lua"
    Invoke-WebRequest -Uri $mod.Url -OutFile $target -UseBasicParsing
    $sha = Get-Sha $target
    if ($sha -ne $mod.NewSha) {
        throw "Downloaded $($mod.Name) has SHA-256 $sha, expected $($mod.NewSha). Nothing was changed."
    }
    $mod | Add-Member -NotePropertyName Staged -NotePropertyValue $target
}

# 3. Back up, then replace.
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
foreach ($mod in $toInstall) {
    $backup = "$($mod.Path).$backupTag-$stamp"
    Copy-Item -LiteralPath $mod.Path -Destination $backup
    Write-Host "$($mod.Name): backed up to $backup"
}
foreach ($mod in $toInstall) {
    Copy-Item -LiteralPath $mod.Staged -Destination $mod.Path -Force
    $sha = Get-Sha $mod.Path
    if ($sha -ne $mod.NewSha) { throw "$($mod.Name) write could not be verified. Run with -Rollback." }
    Write-Host "$($mod.Name): installed $($mod.NewVersion) (SHA-256 $sha)"
}

Remove-Item -LiteralPath $staging -Recurse -Force
Write-Host ''
Write-Host 'Done. Both mods load at the next game-server restart. Nothing else was changed.'
Write-Host 'Self-slay stays off until SELF_SLAY_ENABLED=true is set on the automation service.'
