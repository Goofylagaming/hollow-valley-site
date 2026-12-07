# Hollow Valley Dino Care mod installer (roadmap #32)
#
# Installs AdminActions v009 and CommandBridge v006.10 (adds self_heal and
# unstuck) so they load at the next game-server restart, and adds both verbs to
# the CommandBridge agent's allowed commands. It does NOT restart the game, edit
# mods.txt or touch any other mod.
#
# Safety:
# - Refuses to change anything unless the live mods are exactly AdminActions
#   v008 and CommandBridge v006.9 (the private-message builds, SHA-256 checked).
# - Takes the new builds from -SourceDir and checks their SHA-256 first.
# - Backs up every file it changes next to the original.
# - -Rollback restores the newest backups made by this script.
#
# Run from an elevated PowerShell on the BinaryLane VPS:
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\Install-HollowValley-DinoCare.ps1 -CheckOnly
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\Install-HollowValley-DinoCare.ps1
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\Install-HollowValley-DinoCare.ps1 -Rollback

[CmdletBinding()]
param(
    [string]$ModsRoot = 'C:\HollowValley\TheIsleServer\TheIsle\Binaries\Win64\ue4ss\Mods',
    [string]$SourceDir = 'C:\HollowValley\Staging\DinoCare',
    [string]$AgentScript = 'C:\HollowValley\Scripts\Run-CommandBridgeAgent.ps1',
    [switch]$Rollback,
    [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'
$backupTag = 'backup-before-dino-care'

$mods = @(
    [pscustomobject]@{
        Name        = 'AdminActions'
        Path        = Join-Path $ModsRoot 'AdminActions\Scripts\main.lua'
        Source      = Join-Path $SourceDir 'AdminActions\Scripts\main.lua'
        LiveVersion = 'v008'
        LiveSha     = 'DD2625A737A4CC5B26CC4A1974A8811FE097787EFB7A5A95B85DB883C8EB7F8A'
        NewVersion  = 'v009'
        NewSha      = '2F8F3CCA5A11327CE7DE34AB22B4AB40E727EDA948DA2DCA9A8B74E49F15B348'
    },
    [pscustomobject]@{
        Name        = 'CommandBridge'
        Path        = Join-Path $ModsRoot 'CommandBridge\Scripts\main.lua'
        Source      = Join-Path $SourceDir 'CommandBridge\Scripts\main.lua'
        LiveVersion = 'v006.9'
        LiveSha     = 'F1ADF281E3BF2D9DB62E1ABD7B701856C6731762AF80F9D27990D78993F4A02A'
        NewVersion  = 'v006.10'
        NewSha      = 'F9C8E968F0E7B3102F17FCFD0AEEF436692FEC9109B3C2B0CA3B11647273E8C1'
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
if (-not (Test-Path -LiteralPath $AgentScript)) { throw "Agent script not found at $AgentScript." }

if ($Rollback) {
    $targets = @($mods | ForEach-Object { $_.Path }) + $AgentScript
    foreach ($path in $targets) {
        $backup = Get-ChildItem -LiteralPath (Split-Path -Parent $path) -Filter "$(Split-Path -Leaf $path).$backupTag-*" -File |
            Sort-Object Name -Descending | Select-Object -First 1
        if (-not $backup) { throw "No $backupTag backup found for $path. Nothing was changed." }
    }
    foreach ($path in $targets) {
        $backup = Get-ChildItem -LiteralPath (Split-Path -Parent $path) -Filter "$(Split-Path -Leaf $path).$backupTag-*" -File |
            Sort-Object Name -Descending | Select-Object -First 1
        Copy-Item -LiteralPath $backup.FullName -Destination $path -Force
        Write-Host "Restored $($backup.Name)"
    }
    Write-Host 'Rollback done. Mods load at the next game-server restart; restart the agent task for its allowlist.'
    return
}

# 1. Live mods must be the exact known builds, or already the new builds.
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
        throw "$($mod.Name) on this server differs from the expected build. Nothing was changed."
    }
}

# 2. The staged new builds must be the reviewed files.
foreach ($mod in $toInstall) {
    if (-not (Test-Path -LiteralPath $mod.Source)) { throw "Staged $($mod.Name) not found at $($mod.Source). Nothing was changed." }
    $sha = Get-Sha $mod.Source
    if ($sha -ne $mod.NewSha) { throw "Staged $($mod.Name) has SHA-256 $sha, expected $($mod.NewSha). Nothing was changed." }
}

$agentText = [IO.File]::ReadAllText($AgentScript)
$agentNeedsVerb = $agentText -notmatch '"self_heal"'
if ($agentNeedsVerb -and $agentText -notmatch '"teleport_to",') {
    throw 'Agent allowlist does not contain "teleport_to", so the Dino Care verbs cannot be added after it. Nothing was changed.'
}

if ($CheckOnly -or ($toInstall.Count -eq 0 -and -not $agentNeedsVerb)) {
    Write-Host "Check finished. Mods to install: $($toInstall.Count). Agent needs the Dino Care verbs: $agentNeedsVerb. Nothing was changed."
    return
}

# 3. Back up, then replace.
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
foreach ($mod in $toInstall) {
    Copy-Item -LiteralPath $mod.Path -Destination "$($mod.Path).$backupTag-$stamp"
    Write-Host "$($mod.Name): backed up"
}
foreach ($mod in $toInstall) {
    Copy-Item -LiteralPath $mod.Source -Destination $mod.Path -Force
    $sha = Get-Sha $mod.Path
    if ($sha -ne $mod.NewSha) { throw "$($mod.Name) write could not be verified. Run with -Rollback." }
    Write-Host "$($mod.Name): installed $($mod.NewVersion) (SHA-256 $sha)"
}

if ($agentNeedsVerb) {
    Copy-Item -LiteralPath $AgentScript -Destination "$AgentScript.$backupTag-$stamp"
    $newline = if ($agentText.Contains("`r`n")) { "`r`n" } else { "`n" }
    $updated = $agentText.Replace("`"teleport_to`",$newline", "`"teleport_to`",$newline        `"self_heal`",$newline        `"unstuck`",$newline")
    [IO.File]::WriteAllText($AgentScript, $updated, (New-Object Text.UTF8Encoding($true)))
    Write-Host 'Agent: added self_heal and unstuck to the allowed commands. Restart the "Hollow Valley Command Bridge Agent" task to load it.'
}

Write-Host ''
Write-Host 'Done. The mods load at the next game-server restart. Nothing else was changed.'
Write-Host 'Dino Care stays off until DINO_CARE_ENABLED=true is set on the automation service.'
