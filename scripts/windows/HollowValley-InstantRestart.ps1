# Hollow Valley instant restart (owner console "Restart now").
# Only for an empty server: no warnings and no 10-minute wait.
# Runs from the on-demand task "Hollow Valley Instant Restart", which the
# management agent starts only after confirming nobody is online. This script
# checks again, runs the existing verified save, stops only the game process
# and leaves the relaunch to the existing StartHollowValley watchdog, the same
# way the 12-hour restart does. It does not change HollowValley-AutoRestart.ps1.
[CmdletBinding()]
param(
    [string]$RconPasswordFile = 'C:\HollowValley\Secrets\rcon-password.txt',
    [string]$SaveScript = 'C:\HollowValley\Scripts\AutoSave-HollowValley.ps1',
    [string]$ProcessName = 'TheIsleServer-Win64-Shipping',
    [string]$LogPath = 'C:\HollowValley\Logs\instant-restart.log'
)

$ErrorActionPreference = 'Stop'

function Write-Log {
    param([string]$Message)
    $line = '[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
    try {
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $LogPath) | Out-Null
        Add-Content -LiteralPath $LogPath -Value $line -Encoding UTF8
    } catch {}
}

# Read-only RCON getplayerdata (0x77). Throws when the list can't be confirmed.
function Get-OnlinePlayerCount {
    $password = (Get-Content -LiteralPath $RconPasswordFile -Raw).Trim()
    if (-not $password) { throw 'RCON password file is empty.' }
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $client.SendTimeout = 3000
        $client.ReceiveTimeout = 3000
        $client.Connect('127.0.0.1', 8888)
        $stream = $client.GetStream()
        $pw = [System.Text.Encoding]::UTF8.GetBytes($password)
        [byte[]]$auth = @([byte]0x01) + $pw
        $stream.Write($auth, 0, $auth.Length)
        $stream.Flush()
        Start-Sleep -Milliseconds 150
        [byte[]]$buffer = New-Object byte[] 65536
        $read = $stream.Read($buffer, 0, $buffer.Length)
        if ($read -le 0 -or [System.Text.Encoding]::UTF8.GetString($buffer, 0, $read) -notmatch 'Password Accepted') {
            throw 'RCON authentication was rejected.'
        }
        [byte[]]$packet = @([byte]0x02, [byte]0x77)
        $stream.Write($packet, 0, $packet.Length)
        $stream.Flush()
        $stream.ReadTimeout = 1500
        $text = New-Object System.Text.StringBuilder
        $deadline = (Get-Date).AddSeconds(4)
        while ((Get-Date) -lt $deadline -and $text.ToString() -notmatch 'PlayerDataEnd') {
            try { $read = $stream.Read($buffer, 0, $buffer.Length) } catch { break }
            if ($read -le 0) { break }
            [void]$text.Append([System.Text.Encoding]::GetEncoding(28591).GetString($buffer, 0, $read))
        }
        $all = $text.ToString()
        $count = @($all -split "`n" | Where-Object { $_.Trim().StartsWith('Name:') }).Count
        if ($count -eq 0 -and $all -notmatch 'PlayerDataEnd') { throw 'Could not confirm the player list.' }
        return $count
    } finally {
        $client.Close()
    }
}

try {
    Write-Log 'Instant restart requested from the owner console.'

    # A cancelled instant restart is not a failure: log it and stop.
    try { $online = Get-OnlinePlayerCount } catch {
        Write-Log "Cancelled: $($_.Exception.Message)"
        exit 0
    }
    if ($online -gt 0) {
        Write-Log "Cancelled: $online player(s) online."
        exit 0
    }

    $before = @(Get-Process -Name $ProcessName -ErrorAction SilentlyContinue)
    if ($before.Count -ne 1) {
        Write-Log "Cancelled: expected one game process, found $($before.Count)."
        exit 0
    }

    Write-Log 'Server is empty. Running the verified save.'
    & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $SaveScript
    if ($LASTEXITCODE -ne 0) {
        Write-Log 'Cancelled: the save could not be confirmed. Server left running.'
        exit 1
    }

    # Someone may have joined during the save.
    try { $online = Get-OnlinePlayerCount } catch { $online = -1 }
    if ($online -ne 0) {
        Write-Log 'Cancelled after the save: a player joined or the list could not be read. Server left running.'
        exit 0
    }

    $oldPid = $before[0].Id
    Write-Log "Stopping $ProcessName PID $oldPid."
    $before | Stop-Process -Force
    $exitBy = (Get-Date).AddSeconds(30)
    while ((Get-Process -Id $oldPid -ErrorAction SilentlyContinue) -and (Get-Date) -lt $exitBy) { Start-Sleep -Milliseconds 500 }
    if (Get-Process -Id $oldPid -ErrorAction SilentlyContinue) {
        Write-Log 'FAILURE: the game process did not exit within 30 seconds.'
        exit 1
    }
    Write-Log 'Game process stopped. The watchdog relaunches it.'

    $startBy = (Get-Date).AddSeconds(180)
    $new = $null
    do {
        Start-Sleep -Seconds 3
        $new = Get-Process -Name $ProcessName -ErrorAction SilentlyContinue | Where-Object { $_.Id -ne $oldPid } | Select-Object -First 1
    } while ($null -eq $new -and (Get-Date) -lt $startBy)
    if ($null -eq $new) {
        Write-Log 'WARNING: the watchdog has not relaunched the game within 180 seconds.'
        exit 1
    }
    Write-Log "Game relaunched. PID $($new.Id). Instant restart done."
    exit 0
} catch {
    Write-Log "FAILURE: $($_.Exception.Message)"
    exit 1
}
