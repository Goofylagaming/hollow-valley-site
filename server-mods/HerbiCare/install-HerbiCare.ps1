# Installs HerbiCare into the live UE4SS Mods folder. Restart the server afterwards.
$ErrorActionPreference = 'Stop'
$src  = Split-Path -Parent $MyInvocation.MyCommand.Path
$mods = 'C:\HollowValley\TheIsleServer\TheIsle\Binaries\Win64\ue4ss\Mods'
$dest = Join-Path $mods 'HerbiCare'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'

New-Item -ItemType Directory -Force -Path (Join-Path $dest 'Scripts') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $dest 'Saved') | Out-Null
Copy-Item (Join-Path $src 'Scripts\main.lua') (Join-Path $dest 'Scripts\main.lua') -Force
Copy-Item (Join-Path $src 'README.md') (Join-Path $dest 'README.md') -Force

$modsTxt = Join-Path $mods 'mods.txt'
$text = Get-Content $modsTxt -Raw
if ($text -notmatch '(?m)^HerbiCare\s*:') {
    Copy-Item $modsTxt "$modsTxt.backup-$stamp"
    if (-not $text.EndsWith("`n")) { $text += "`r`n" }
    $text += "HerbiCare : 1`r`n"
    Set-Content -Path $modsTxt -Value $text -NoNewline -Encoding ASCII
    Write-Host "Added HerbiCare to mods.txt (backup mods.txt.backup-$stamp)"
} else {
    Write-Host 'HerbiCare already listed in mods.txt'
}
Write-Host "Installed to $dest. Restart the server to load it."
