# Hollow Valley SkinStudio v011.1 installer (premium glow)
#
# Installs SkinStudio v011.1 (the live v011 plus premium glow colours only;
# built from server-mods/SkinStudio/releases/v011.1-glow) so it loads at the next game-server restart. It does
# NOT restart the game, edit mods.txt, change the CommandBridge agent or touch
# any other mod.
#
# Safety:
# - Refuses to change anything unless the live SkinStudio is exactly v011
#   (SHA-256 checked), or already v011.1.
# - Takes the new build from -SourceDir and checks its SHA-256 first.
# - Backs up the file it changes next to the original.
# - -Rollback restores the newest backup made by this script.
#
# Run from an elevated PowerShell on the BinaryLane VPS:
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\Install-HollowValley-SkinStudioGlow.ps1
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\Install-HollowValley-SkinStudioGlow.ps1 -CheckOnly
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\Install-HollowValley-SkinStudioGlow.ps1 -Rollback

[CmdletBinding()]
param(
    [string]$ModsRoot = 'C:\HollowValley\TheIsleServer\TheIsle\Binaries\Win64\ue4ss\Mods',
    [string]$SourceDir = 'C:\HollowValley\Staging\SkinStudioGlow',
    [switch]$Rollback,
    [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'
$backupTag = 'backup-before-skinstudio-glow'
$path = Join-Path $ModsRoot 'SkinStudio\Scripts\main.lua'
$source = Join-Path $SourceDir 'SkinStudio\Scripts\main.lua'
$liveSha = '098F0BD96D46E63A6896431822954D9B0E4E04D252CE927A81572538E6804018'
$newSha = 'DB062C9726EA250199B03744C5A75072C534CC0CE4F29191FFA0F7811BA945D9'

function Get-Sha([string]$Path) { (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToUpperInvariant() }

if (-not (Test-Path -LiteralPath $path)) { throw "SkinStudio not found at $path. Pass -ModsRoot with the live ue4ss\Mods folder." }

if ($Rollback) {
    $backup = Get-ChildItem -LiteralPath (Split-Path -Parent $path) -Filter "main.lua.$backupTag-*" -File | Sort-Object Name -Descending | Select-Object -First 1
    if (-not $backup) { throw "No $backupTag backup found. Nothing was changed." }
    Copy-Item -LiteralPath $backup.FullName -Destination $path -Force
    Write-Host "Restored $($backup.Name). It loads at the next game-server restart."
    return
}

$sha = Get-Sha $path
if ($sha -eq $newSha) { Write-Host 'SkinStudio: already v011.1. Nothing was changed.'; return }
if ($sha -ne $liveSha) {
    Write-Host "SkinStudio: live file SHA-256 is $sha"
    Write-Host "  expected v011 $liveSha"
    throw 'SkinStudio on this server differs from the expected build. Nothing was changed.'
}
Write-Host 'SkinStudio: live file is v011 as expected.'
if (-not (Test-Path -LiteralPath $source)) { throw "Staged SkinStudio not found at $source. Nothing was changed." }
$stagedSha = Get-Sha $source
if ($stagedSha -ne $newSha) { throw "Staged SkinStudio has SHA-256 $stagedSha, expected $newSha. Nothing was changed." }
if ($CheckOnly) { Write-Host 'Check finished. SkinStudio would be installed. Nothing was changed.'; return }

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
Copy-Item -LiteralPath $path -Destination "$path.$backupTag-$stamp"
Write-Host 'SkinStudio: backed up'
Copy-Item -LiteralPath $source -Destination $path -Force
if ((Get-Sha $path) -ne $newSha) { throw 'SkinStudio write could not be verified. Run with -Rollback.' }
Write-Host "SkinStudio: installed v011.1 (SHA-256 $newSha)"
Write-Host ''
Write-Host 'Done. The mod loads at the next game-server restart. Nothing else was changed.'
