# Hollow Valley owner management agent v0.9.1
# v0.9.3 adds loot_carcass (BodyDrop carcass at a loot drop) and loot_guard (EventAI 0.2.32 lootguard pack).
# Outbound HTTPS only. No inbound RDP, RCON, WinRM or arbitrary shell endpoint.
# v0.3 adds the owner console actions. Every action is a fixed, named operation
# with re-validated parameters: local RCON on 127.0.0.1, four allowlisted
# Game.ini keys (backed up first), the existing restart and save scripts, and the
# EventAI mod's file inboxes. Nothing received from the website is ever executed
# as a script or command line.
# v0.4 adds an instant restart that only runs when nobody is online.
# v0.5 adds AI spawns at saved EventAI spawn points (EventAI pack 8 'anchorspawn').
# v0.6 reports game save backups (HollowValley-SaveBackup.ps1) and can start the
# "Hollow Valley Save Backup" task on demand. It never restores saves itself.
# v0.7 keeps the supporter queue-skip list (VIPs= lines in Game.ini). It only
# adds and removes the VIPs it manages itself (remembered in
# C:\HollowValley\State\supporter-vips.json) and leaves hand-added VIPs alone.
# v0.8 adds in-game staff commands (mentor/moderator roles). It reads only NEW
# chat lines that start with "!" from the game log and posts them to the
# website, which checks the sender's staff role. The website can then ask for
# three fixed AdminActions mod calls: staff_teleport, staff_unstuck, staff_slay.
# Up to 5 jobs are run per poll so staff replies are not held up.
# v0.8.1 relays player messages from the HerbiCare mod (e.g. "next fruit drop
# in 15 min"): it reads Mods\HerbiCare\Saved\outbox.ndjson and sends each line
# with the game's own direct-message RCON command (0x11). Steam ID must be 17
# digits, text is cleaned and capped, and at most 10 are sent per poll.
# v0.9 adds the Roadmap 2 world rules and the full settings editor:
#  - teleport_point: AdminActions v010 moves one player's live dinosaur to an
#    exact spot staff saved in game (spawn choice #35, Arena Nights #46);
#  - grant_prime: the DinoStorage mod's existing "prime" command (#45);
#  - every Game.ini line is reported with the heartbeat (passwords, tokens and
#    webhooks replaced by [hidden]), and set_game_ini / restore_game_ini change
#    lines or put a backup back (#40). Edits only apply when Game.ini still
#    matches the hash the website saw, Game.ini is backed up first, and secret
#    keys can't be changed from the website.
# v0.9.5 reports memory use, the ServerFps mod's last frame-rate summary and
# damaged-save results with the heartbeat, and lets set_ai_density change only
# the running game (liveOnly) without touching Game.ini.
[CmdletBinding()]
param(
    [ValidateSet('https://hollow-valley-management-staging.onrender.com', 'https://hollowvalleyisle.com')]
    [string]$SiteUrl = 'https://hollow-valley-management-staging.onrender.com',
    [ValidateSet('C:\HollowValley\Secrets\management-agent-token.txt', 'C:\HollowValley\Secrets\management-agent-production-token.txt')]
    [string]$TokenFile = 'C:\HollowValley\Secrets\management-agent-token.txt',
    [int]$PollSeconds = 10,
    [switch]$StatusOnly,
    [switch]$AllowTaskWrites
)

$ErrorActionPreference = 'Stop'
if ($SiteUrl -notmatch '^https://[a-zA-Z0-9.-]+(?::443)?/?$') {
    throw 'SiteUrl must be a trusted HTTPS hostname without path or query.'
}
if ($PollSeconds -lt 10 -or $PollSeconds -gt 120) {
    throw 'PollSeconds must be between 10 and 120.'
}

$production = $SiteUrl -eq 'https://hollowvalleyisle.com'
$expectedTokenFile = if ($production) {
    'C:\HollowValley\Secrets\management-agent-production-token.txt'
} else {
    'C:\HollowValley\Secrets\management-agent-token.txt'
}
if ($TokenFile -ne $expectedTokenFile) {
    throw 'Management site and token-file environments do not match.'
}
if ($AllowTaskWrites -and -not $production) {
    throw 'Management writes cannot be enabled for the staging agent.'
}
if (-not (Test-Path -LiteralPath $TokenFile)) {
    throw "Management token file is missing: $TokenFile"
}
$token = (Get-Content -LiteralPath $TokenFile -Raw).Trim()
if ($token.Length -lt 32) { throw 'Dedicated management token is too short.' }
$apiBase = $SiteUrl.TrimEnd('/') + '/api/binarylane-management'
$headers = @{ Authorization = "Bearer $token" }

# Prevent a duplicate agent when Task Scheduler restarts this process.
$mutex = [System.Threading.Mutex]::new($false, 'Global\HollowValleyServerManagementAgent')
$mutexHeld = $false
try {
    try { $mutexHeld = $mutex.WaitOne(0) }
    catch [System.Threading.AbandonedMutexException] { $mutexHeld = $true }
    if (-not $mutexHeld) {
        Write-Host 'A management agent is already running; exiting.'
        exit 0
    }

    $taskNames = [ordered]@{
        watchdog = 'Hollow Valley Watchdog Handoff'
        scheduled_restart = 'Hollow Valley 12 Hour Restart'
        autosave = 'Hollow Valley Auto Save'
        scanner = 'Hollow Valley Player Scanner'
        command_bridge = 'Hollow Valley Command Bridge Agent'
        combat_forwarder = 'HollowValleyCombatForwarder'
        legacy_combat_forwarder = 'Hollow Valley Chat Combat Forwarder'
    }

    function Get-TaskState {
        param([string]$Name)
        $task = Get-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $task) { return 'Missing' }
        return [string]$task.State
    }

    $GameIniPath = 'C:\HollowValley\TheIsleServer\TheIsle\Saved\Config\WindowsServer\Game.ini'
    $GameIniBackupDir = 'C:\HollowValley\Backups\GameIni'
    $RconPasswordFile = 'C:\HollowValley\Secrets\rcon-password.txt'
    $SaveScript = 'C:\HollowValley\Scripts\AutoSave-HollowValley.ps1'
    $InstantRestartTask = 'Hollow Valley Instant Restart'
    $SaveBackupTask = 'Hollow Valley Save Backup'
    $SaveBackupStatus = 'C:\HollowValley\Backups\Saves\latest.json'
    $ServerFpsFile = 'C:\HollowValley\TheIsleServer\TheIsle\Saved\ServerFps\fps.json'
    $ModsDir = 'C:\HollowValley\TheIsleServer\TheIsle\Binaries\Win64\ue4ss\Mods'
    $EventAiSaved = Join-Path $ModsDir 'EventAI\Saved'
    $EventAiOwner = '76561198038977506'
    $ChatLogPath = 'C:\HollowValley\TheIsleServer\TheIsle\Saved\Logs\TheIsle.log'
    $AdminActionsSaved = Join-Path $ModsDir 'AdminActions\Saved'
    $script:chatOffset = -1
    $script:chatFileStamp = ''
    $chatPattern = '^\[[^\]]+\]\[[^\]]+\]LogTheIsleChatData: \[[^\]]+\] \[(?<channel>Global|Spatial|Admin)\](?: \[GROUP-[^\]]+\])? (?<name>.{1,80}?) \[(?<steam>\d{17})\]: (?<message>!.{1,200})$'
    $ConsoleLog = 'C:\HollowValley\Logs\owner-console-actions.log'
    # Game.ini keys the console may change, and nothing else.
    $IniKeys = @{
        GrowthMultiplier = '^[0-9](\.[0-9]{1,2})?$'
        AIDensity = '^[0-9](\.[0-9]{1,2})?$'
        bSpawnAI = '^(true|false)$'
        AISpawnInterval = '^[0-9]{2,3}$'
    }

    function Write-ConsoleLog {
        param([string]$Text)
        try {
            Add-Content -LiteralPath $ConsoleLog -Value ('[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Text)
        } catch {}
    }

    function Get-SafeLogTail {
        param([string]$Path)
        if (-not (Test-Path -LiteralPath $Path)) { return @() }
        try {
            return @(
                Get-Content -LiteralPath $Path -Tail 12 -ErrorAction Stop |
                    ForEach-Object {
                        $line = [string]$_
                        $line = $line -replace '(?i)(Bearer\s+)[^\s]+', '$1[REDACTED]'
                        $line = $line -replace '(?i)\b(token|password|secret|authorization)\s*[:=]\s*.*$', '$1=[REDACTED]'
                        if ($line.Length -gt 300) { $line = $line.Substring(0, 300) }
                        $line
                    }
            )
        } catch { return @() }
    }

    function Read-GameSettings {
        if (-not (Test-Path -LiteralPath $GameIniPath)) { return $null }
        $values = @{}
        $disabled = @()
        foreach ($line in [System.IO.File]::ReadAllLines($GameIniPath)) {
            if ($line -match '^\s*(GrowthMultiplier|AIDensity|bSpawnAI|AISpawnInterval|MaxPlayerCount|ServerName)\s*=\s*(.*)$') {
                $values[$Matches[1]] = $Matches[2].Trim()
            } elseif ($line -match '^\s*DisallowedAIClasses\s*=\s*([A-Za-z]+)\s*$') {
                $disabled += $Matches[1]
            }
        }
        $num = { param($v) $d = 0.0; if ([double]::TryParse([string]$v, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$d)) { $d } else { $null } }
        return @{
            growthMultiplier = & $num $values['GrowthMultiplier']
            aiDensity = & $num $values['AIDensity']
            aiSpawnInterval = & $num $values['AISpawnInterval']
            spawnAi = if ($values.ContainsKey('bSpawnAI')) { $values['bSpawnAI'] -eq 'true' } else { $null }
            maxPlayers = & $num $values['MaxPlayerCount']
            serverName = [string]$values['ServerName']
            disabledAiClasses = @($disabled)
        }
    }

    function Read-EventAiState {
        $state = @{ modEnabled = $false; lastAction = @() }
        $modsTxt = Join-Path $ModsDir 'mods.txt'
        if (Test-Path -LiteralPath $modsTxt) {
            $state.modEnabled = [bool](Select-String -LiteralPath $modsTxt -Pattern '^\s*EventAI\s*:\s*1\s*$' -Quiet)
        }
        $wild = Join-Path $EventAiSaved 'wild_state.txt'
        if (Test-Path -LiteralPath $wild) {
            foreach ($line in Get-Content -LiteralPath $wild -TotalCount 10) {
                if ($line -match '^enabled=(0|1)$') { $state.wildEnabled = ($Matches[1] -eq '1') }
                elseif ($line -match '^budget=(\d{1,2})$') { $state.wildBudget = [int]$Matches[1] }
                elseif ($line -match '^flank=(0|1)$') { $state.wildFlank = ($Matches[1] -eq '1') }
            }
        }
        $state.lastAction = @(Get-SafeLogTail -Path (Join-Path $EventAiSaved 'last_aievent_action.txt') | Select-Object -Last 6)
        # Saved spawn points (!aianchor add <name>). Only the names leave the VPS.
        $anchors = New-Object System.Collections.Generic.List[string]
        $anchorFile = Join-Path $EventAiSaved 'ai_anchors.txt'
        if (Test-Path -LiteralPath $anchorFile) {
            foreach ($line in Get-Content -LiteralPath $anchorFile -TotalCount 200) {
                $name = ([string]$line).Trim() -split '[\s,;|=]+' | Select-Object -First 1
                if ($name -match '^[A-Za-z0-9]{1,20}$' -and -not $anchors.Contains($name) -and $anchors.Count -lt 50) { $anchors.Add($name) }
            }
        }
        $state.anchors = @($anchors)
        return $state
    }

    # Latest result written by HollowValley-SaveBackup.ps1. Only these fields leave the VPS.
    function Read-BackupState {
        $state = @{ task = (Get-TaskState -Name $SaveBackupTask) }
        if (Test-Path -LiteralPath $SaveBackupStatus) {
            try {
                $raw = Get-Content -LiteralPath $SaveBackupStatus -Raw | ConvertFrom-Json
                $state.ok = [bool]$raw.ok
                $state.at = [string]$raw.at
                $state.latest = [string]$raw.latest
                $state.files = [int64]$raw.files
                $state.bytes = [int64]$raw.bytes
                $state.count = [int]$raw.count
                $state.message = [string]$raw.message
                if ($null -ne $raw.damaged) { $state.damaged = [int]$raw.damaged }
                $state.lastGood = [string]$raw.lastGood
            } catch {}
        }
        return $state
    }

    # Memory in MB, plus the last summary from the read-only ServerFps mod when it is installed.
    function Read-PerformanceState {
        param($Process)
        $state = @{}
        if ($Process) { $state.gameMemoryMb = [math]::Round($Process.WorkingSet64 / 1MB) }
        try {
            $os = Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction Stop
            $state.freeMemoryMb = [math]::Round($os.FreePhysicalMemory / 1KB)
            $state.totalMemoryMb = [math]::Round($os.TotalVisibleMemorySize / 1KB)
        } catch {}
        if (Test-Path -LiteralPath $ServerFpsFile) {
            try {
                $fps = Get-Content -LiteralPath $ServerFpsFile -Raw | ConvertFrom-Json
                $state.avgFps = [double]$fps.avgFps
                $state.minFps = [double]$fps.minFps
                $state.fpsAt = if ($fps.sampledAt -is [datetime]) { $fps.sampledAt.ToUniversalTime().ToString('o') } else { [string]$fps.sampledAt }
            } catch {}
        }
        return $state
    }

    function Get-Snapshot {
        $sampledAt = (Get-Date).ToUniversalTime().ToString('o')
        $processes = @(Get-Process -Name 'TheIsleServer-Win64-Shipping' -ErrorAction SilentlyContinue)
        $gamePid = $null
        $started = $null
        $rconOwned = $false
        if ($processes.Count -eq 1) {
            $gamePid = [int]$processes[0].Id
            $started = $processes[0].StartTime.ToUniversalTime().ToString('o')
            $rcon = @(Get-NetTCPConnection -LocalPort 8888 -State Listen -ErrorAction SilentlyContinue |
                Where-Object { $_.OwningProcess -eq $gamePid })
            $rconOwned = ($rcon.Count -gt 0)
        }

        $states = @{}
        foreach ($key in $taskNames.Keys) {
            $states[$key] = Get-TaskState -Name $taskNames[$key]
        }
        return @{
            sampledAt = $sampledAt
            agentVersion = 'v0.9.5-care'
            allowTaskWrites = [bool]$AllowTaskWrites
            consoleActions = $true
            staffActions = $true
            worldActions = $true
            liveAiDensity = $true
            performance = (Read-PerformanceState -Process $(if ($processes.Count -eq 1) { $processes[0] } else { $null }))
            settings = (Read-GameSettings)
            gameIni = (Read-GameIniAll)
            eventAi = (Read-EventAiState)
            backups = (Read-BackupState)
            server = @{
                pid = $gamePid
                processCount = $processes.Count
                startedAt = $started
                rconOwnedByGame = $rconOwned
            }
            tasks = $states
            logs = @{
                restart = @(Get-SafeLogTail -Path 'C:\HollowValley\Logs\scheduled-restart.log')
                forwarder = @(Get-SafeLogTail -Path 'C:\HollowValley\ChatFeed\game-chat-forwarder-task.log')
                bridge = @(Get-SafeLogTail -Path 'C:\HollowValley\Logs\command-bridge-agent.log')
                console = @(Get-SafeLogTail -Path $ConsoleLog)
            }
        }
    }

    function Send-Json {
        param([string]$Path, [hashtable]$Body)
        $json = ConvertTo-Json -InputObject $Body -Depth 7 -Compress
        return Invoke-RestMethod -Uri ($apiBase + $Path) -Method Post -Headers $headers -ContentType 'application/json' -Body $json -TimeoutSec 15
    }

    function Find-RunningAgent {
        param([string]$Target)
        $pattern = if ($Target -eq 'command_bridge') {
            'Run-CommandBridgeAgent\.ps1'
        } else {
            'game-chat-forwarder\.js'
        }
        $processes = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
            Where-Object {
                $_.Name -in @('powershell.exe','pwsh.exe','node.exe') -and
                $_.CommandLine -match $pattern
            })
        return ($processes.Count -gt 0)
    }

    # ---------------------------------------------------------------- console
    function Assert-Text {
        param($Value, [int]$Max)
        $text = [string]$Value
        if ([string]::IsNullOrWhiteSpace($text) -or $text.Length -gt $Max -or $text -match '[\x00-\x1f\x7f]') {
            throw 'Rejected: invalid text parameter.'
        }
        return $text.Trim()
    }
    function Assert-SteamId {
        param($Value)
        $id = [string]$Value
        if ($id -notmatch '^\d{17}$') { throw 'Rejected: invalid Steam ID.' }
        return $id
    }
    function Assert-Number {
        param($Value, [double]$Min, [double]$Max, [switch]$Integer)
        $n = 0.0
        if (-not [double]::TryParse([string]$Value, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$n)) {
            throw 'Rejected: invalid number.'
        }
        if ($n -lt $Min -or $n -gt $Max -or ($Integer -and $n -ne [math]::Floor($n))) {
            throw 'Rejected: number out of range.'
        }
        return $n
    }
    function Format-Number {
        param([double]$Value)
        return $Value.ToString('0.##', [Globalization.CultureInfo]::InvariantCulture)
    }

    # Local Evrima RCON: 0x01 auth, then 0x02 + command byte + UTF-8 arguments.
    function Invoke-HVRcon {
        param([byte]$Code, [string]$Arguments = '')
        $allowed = @(0x10, 0x11, 0x13, 0x22, 0x30, 0x91, 0x92)
        if ($allowed -notcontains $Code) { throw 'Rejected: RCON command not in the allowlist.' }
        $password = (Get-Content -LiteralPath $RconPasswordFile -Raw).Trim()
        if (-not $password) { throw 'RCON password file is empty.' }
        $client = [System.Net.Sockets.TcpClient]::new()
        try {
            $client.SendTimeout = 3000
            $client.ReceiveTimeout = 3000
            $client.Connect('127.0.0.1', 8888)
            $stream = $client.GetStream()
            $pw = [Text.Encoding]::UTF8.GetBytes($password)
            $auth = [byte[]]::new($pw.Length + 1)
            $auth[0] = 0x01
            [Array]::Copy($pw, 0, $auth, 1, $pw.Length)
            $stream.Write($auth, 0, $auth.Length)
            $stream.Flush()
            Start-Sleep -Milliseconds 150
            $buffer = [byte[]]::new(4096)
            $read = $stream.Read($buffer, 0, $buffer.Length)
            if ($read -le 0 -or [Text.Encoding]::UTF8.GetString($buffer, 0, $read) -notmatch 'Password Accepted') {
                throw 'RCON authentication was rejected.'
            }
            $argBytes = [Text.Encoding]::UTF8.GetBytes($Arguments)
            $packet = [byte[]]::new($argBytes.Length + 2)
            $packet[0] = 0x02
            $packet[1] = $Code
            [Array]::Copy($argBytes, 0, $packet, 2, $argBytes.Length)
            $stream.Write($packet, 0, $packet.Length)
            $stream.Flush()
            Start-Sleep -Milliseconds 300
            $reply = ''
            try {
                $stream.ReadTimeout = 1500
                $read = $stream.Read($buffer, 0, $buffer.Length)
                if ($read -gt 0) { $reply = [Text.Encoding]::UTF8.GetString($buffer, 0, $read).Trim([char]0, ' ', "`r", "`n") }
            } catch {}
            if ($reply.Length -gt 200) { $reply = $reply.Substring(0, 200) }
            return $reply
        } finally {
            $client.Close()
        }
    }

    # Read-only: how many players are on the server right now. Throws when the
    # answer can't be confirmed, so callers treat "unknown" as "not empty".
    function Get-HVOnlineCount {
        $password = (Get-Content -LiteralPath $RconPasswordFile -Raw).Trim()
        if (-not $password) { throw 'RCON password file is empty.' }
        $client = [System.Net.Sockets.TcpClient]::new()
        try {
            $client.SendTimeout = 3000
            $client.ReceiveTimeout = 3000
            $client.Connect('127.0.0.1', 8888)
            $stream = $client.GetStream()
            $pw = [Text.Encoding]::UTF8.GetBytes($password)
            $auth = [byte[]]::new($pw.Length + 1)
            $auth[0] = 0x01
            [Array]::Copy($pw, 0, $auth, 1, $pw.Length)
            $stream.Write($auth, 0, $auth.Length)
            $stream.Flush()
            Start-Sleep -Milliseconds 150
            $buffer = [byte[]]::new(65536)
            $read = $stream.Read($buffer, 0, $buffer.Length)
            if ($read -le 0 -or [Text.Encoding]::UTF8.GetString($buffer, 0, $read) -notmatch 'Password Accepted') {
                throw 'RCON authentication was rejected.'
            }
            $packet = [byte[]]@(0x02, 0x77)
            $stream.Write($packet, 0, $packet.Length)
            $stream.Flush()
            $text = [Text.StringBuilder]::new()
            $deadline = (Get-Date).AddSeconds(4)
            $stream.ReadTimeout = 1500
            while ((Get-Date) -lt $deadline -and $text.ToString() -notmatch 'PlayerDataEnd') {
                try { $read = $stream.Read($buffer, 0, $buffer.Length) } catch { break }
                if ($read -le 0) { break }
                $null = $text.Append([Text.Encoding]::GetEncoding(28591).GetString($buffer, 0, $read))
            }
            $all = $text.ToString()
            $count = @($all -split "`n" | Where-Object { $_.Trim().StartsWith('Name:') }).Count
            if ($count -eq 0 -and $all -notmatch 'PlayerDataEnd') { throw 'Could not confirm the player list.' }
            return $count
        } finally {
            $client.Close()
        }
    }

    # Change one allowlisted Game.ini key, after a timestamped backup.
    function Set-GameIniValue {
        param([string]$Key, [string]$Value)
        if (-not $IniKeys.ContainsKey($Key)) { throw 'Rejected: Game.ini key not in the allowlist.' }
        if ($Value -notmatch $IniKeys[$Key]) { throw 'Rejected: Game.ini value has an unexpected format.' }
        if (-not (Test-Path -LiteralPath $GameIniPath)) { throw 'Game.ini not found.' }
        New-Item -ItemType Directory -Path $GameIniBackupDir -Force | Out-Null
        $backup = Join-Path $GameIniBackupDir ('Game.ini.' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.bak')
        Copy-Item -LiteralPath $GameIniPath -Destination $backup -Force
        Get-ChildItem -LiteralPath $GameIniBackupDir -Filter 'Game.ini.*.bak' |
            Sort-Object LastWriteTime -Descending | Select-Object -Skip 30 | Remove-Item -Force
        $lines = [System.Collections.Generic.List[string]]::new([string[]][System.IO.File]::ReadAllLines($GameIniPath))
        $pattern = '^\s*' + [regex]::Escape($Key) + '\s*='
        $found = $false
        for ($i = 0; $i -lt $lines.Count; $i++) {
            if ($lines[$i] -match $pattern) { $lines[$i] = "$Key=$Value"; $found = $true }
        }
        if (-not $found) {
            $section = $lines.IndexOf('[/Script/TheIsle.TIGameSession]')
            if ($section -lt 0) { throw 'Game.ini session section not found; no change made.' }
            $lines.Insert($section + 1, "$Key=$Value")
        }
        $tmp = $GameIniPath + '.console-tmp'
        [System.IO.File]::WriteAllText($tmp, (($lines -join "`r`n") + "`r`n"), [Text.UTF8Encoding]::new($false))
        Move-Item -LiteralPath $tmp -Destination $GameIniPath -Force
        return "Game.ini $Key=$Value (backup $(Split-Path -Leaf $backup))"
    }

    # Full settings editor (#40, v0.9). Secret values never leave the VPS.
    $IniSecretKey = '(?i)password|secret|token|webhook|apikey'
    function Get-GameIniHash {
        $sha = [System.Security.Cryptography.SHA256]::Create()
        try { return (($sha.ComputeHash([System.IO.File]::ReadAllBytes($GameIniPath)) | ForEach-Object { $_.ToString('x2') }) -join '') }
        finally { $sha.Dispose() }
    }
    function Read-GameIniAll {
        if (-not (Test-Path -LiteralPath $GameIniPath)) { return $null }
        $section = ''
        $out = [System.Collections.Generic.List[object]]::new()
        foreach ($line in [System.IO.File]::ReadAllLines($GameIniPath)) {
            if ($line -match '^\s*\[(.+?)\]\s*$') { $section = $Matches[1]; continue }
            if ($line -match '^\s*([A-Za-z][A-Za-z0-9_.]{0,63})\s*=(.*)$') {
                $key = $Matches[1]
                $value = if ($key -match $IniSecretKey) { '[hidden]' } else { $Matches[2].Trim() }
                if ($value.Length -gt 300) { $value = $value.Substring(0, 300) }
                $out.Add(@{ section = $section; key = $key; value = $value })
                if ($out.Count -ge 600) { break }
            }
        }
        $backups = @()
        if (Test-Path -LiteralPath $GameIniBackupDir) {
            $backups = @(Get-ChildItem -LiteralPath $GameIniBackupDir -Filter 'Game.ini.*.bak' | Sort-Object LastWriteTime -Descending | Select-Object -First 30 | ForEach-Object { $_.Name })
        }
        return @{ hash = (Get-GameIniHash); lines = @($out); backups = $backups }
    }
    function Backup-GameIni {
        New-Item -ItemType Directory -Path $GameIniBackupDir -Force | Out-Null
        $backup = Join-Path $GameIniBackupDir ('Game.ini.' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.bak')
        Copy-Item -LiteralPath $GameIniPath -Destination $backup -Force
        Get-ChildItem -LiteralPath $GameIniBackupDir -Filter 'Game.ini.*.bak' |
            Sort-Object LastWriteTime -Descending | Select-Object -Skip 30 | Remove-Item -Force
        return (Split-Path -Leaf $backup)
    }
    function Set-GameIniLines {
        param([string]$ExpectHash, [object[]]$Changes)
        if (-not (Test-Path -LiteralPath $GameIniPath)) { throw 'Game.ini not found.' }
        if ($ExpectHash -notmatch '^[0-9a-f]{64}$') { throw 'Rejected: invalid settings version.' }
        if ((Get-GameIniHash) -ne $ExpectHash) { throw 'Game.ini changed since the console loaded it. Reload and try again; nothing was changed.' }
        if ($Changes.Count -lt 1 -or $Changes.Count -gt 40) { throw 'Rejected: 1 to 40 changes at a time.' }
        $lines = [System.Collections.Generic.List[string]]::new([string[]][System.IO.File]::ReadAllLines($GameIniPath))
        foreach ($c in $Changes) {
            $sectionName = [string]$c.section
            $key = [string]$c.key
            if ($sectionName -notmatch '^[A-Za-z0-9_./ -]{1,120}$') { throw 'Rejected: invalid section.' }
            if ($key -notmatch '^[A-Za-z][A-Za-z0-9_.]{0,63}$') { throw 'Rejected: invalid setting name.' }
            if ($key -match $IniSecretKey) { throw "Rejected: $key can only be changed on the VPS." }
            $occurrence = [int]$c.occurrence
            $remove = ($c.remove -eq $true)
            $value = [string]$c.value
            if (-not $remove -and ($value.Length -gt 300 -or $value -match '[\x00-\x1f\x7f]' -or $value -eq '[hidden]')) { throw "Rejected: invalid value for $key." }
            # Find the section's header and its last line.
            $start = -1; $end = $lines.Count
            for ($i = 0; $i -lt $lines.Count; $i++) {
                if ($lines[$i] -match '^\s*\[(.+?)\]\s*$') {
                    if ($start -ge 0) { $end = $i; break }
                    if ($Matches[1] -eq $sectionName) { $start = $i }
                }
            }
            if ($occurrence -eq -1) {
                if ($remove) { throw 'Rejected: nothing to remove.' }
                if ($start -lt 0) {
                    $lines.Add('')
                    $lines.Add("[$sectionName]")
                    $lines.Add("$key=$value")
                } else {
                    $at = $end
                    while ($at - 1 -gt $start -and [string]::IsNullOrWhiteSpace($lines[$at - 1])) { $at-- }
                    $lines.Insert($at, "$key=$value")
                }
                continue
            }
            if ($start -lt 0) { throw "Section [$sectionName] not found; nothing was changed." }
            $seen = 0; $hit = -1
            $pattern = '^\s*' + [regex]::Escape($key) + '\s*='
            for ($i = $start + 1; $i -lt $end; $i++) {
                if ($lines[$i] -match $pattern) {
                    if ($seen -eq $occurrence) { $hit = $i; break }
                    $seen++
                }
            }
            if ($hit -lt 0) { throw "$key (line $occurrence) not found; nothing was changed." }
            if ($remove) { $lines.RemoveAt($hit) } else { $lines[$hit] = "$key=$value" }
        }
        $backup = Backup-GameIni
        $tmp = $GameIniPath + '.console-tmp'
        [System.IO.File]::WriteAllText($tmp, (($lines -join "`r`n") + "`r`n"), [Text.UTF8Encoding]::new($false))
        Move-Item -LiteralPath $tmp -Destination $GameIniPath -Force
        return "Game.ini: $($Changes.Count) change(s) saved (backup $backup). Most settings apply at the next restart."
    }
    function Restore-GameIni {
        param([string]$Name)
        if ($Name -notmatch '^Game\.ini\.\d{8}-\d{6}\.bak$') { throw 'Rejected: invalid backup name.' }
        $source = Join-Path $GameIniBackupDir $Name
        if (-not (Test-Path -LiteralPath $source)) { throw "Backup $Name not found on the VPS." }
        $current = Backup-GameIni
        Copy-Item -LiteralPath $source -Destination $GameIniPath -Force
        return "Game.ini restored from $Name (the replaced file was saved as $current). Applies at the next restart."
    }

    # Prime goals (#45): the DinoStorage mod's existing "prime" verb via its cmd.flag file.
    function Invoke-DinoStoragePrime {
        param([string]$Steam, [string]$JobId)
        $Steam = Assert-SteamId $Steam
        $saved = Join-Path $ModsDir 'DinoStorage\Saved'
        if (-not (Test-Path -LiteralPath $saved)) { throw 'The DinoStorage mod is not installed.' }
        $id = 'prime-' + $JobId
        [System.IO.File]::AppendAllText((Join-Path $saved 'cmd.flag'), "[$id] prime $Steam`n", [Text.UTF8Encoding]::new($false))
        $results = Join-Path $ModsDir 'CommandBridge\Saved\results.ndjson'
        $deadline = (Get-Date).AddSeconds(15)
        while ((Get-Date) -lt $deadline) {
            Start-Sleep -Milliseconds 700
            if (-not (Test-Path -LiteralPath $results)) { continue }
            $hit = Get-Content -LiteralPath $results -Tail 300 -ErrorAction SilentlyContinue |
                Where-Object { $_ -like ('*"id":"' + $id + '"*') } | Select-Object -Last 1
            if ($hit) {
                $r = $hit | ConvertFrom-Json
                if (-not $r.ok) { throw ('DinoStorage: ' + [string]$r.msg) }
                return ('DinoStorage: ' + [string]$r.msg)
            }
        }
        return 'Sent to DinoStorage; no reply within 15 seconds.'
    }

    # Supporter queue skip (#52): VIPs= lines under [/Script/TheIsle.TIGameStateBase].
    function Sync-SupporterVips {
        param([string[]]$SteamIds)
        foreach ($id in $SteamIds) { if ($id -notmatch '^\d{17}$') { throw 'Rejected: invalid SteamID64 in queue skip list.' } }
        if ($SteamIds.Count -gt 500) { throw 'Rejected: queue skip list too long.' }
        if (-not (Test-Path -LiteralPath $GameIniPath)) { throw 'Game.ini not found.' }
        $stateDir = 'C:\HollowValley\State'
        $stateFile = Join-Path $stateDir 'supporter-vips.json'
        $managed = @()
        if (Test-Path -LiteralPath $stateFile) {
            $managed = @((Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json).steamIds | ForEach-Object { [string]$_ } | Where-Object { $_ -match '^\d{17}$' })
        }
        New-Item -ItemType Directory -Path $GameIniBackupDir -Force | Out-Null
        $backup = Join-Path $GameIniBackupDir ('Game.ini.' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.bak')
        Copy-Item -LiteralPath $GameIniPath -Destination $backup -Force
        $lines = [System.Collections.Generic.List[string]]::new([string[]][System.IO.File]::ReadAllLines($GameIniPath))
        $section = '[/Script/TheIsle.TIGameStateBase]'
        $start = $lines.IndexOf($section)
        if ($start -lt 0) { $lines.Add(''); $lines.Add($section); $start = $lines.Count - 1 }
        $end = $lines.Count
        for ($i = $start + 1; $i -lt $lines.Count; $i++) { if ($lines[$i] -match '^\s*\[') { $end = $i; break } }
        # VIPs already in the section that we didn't add are hand-added: keep them.
        $existing = @()
        for ($i = $start + 1; $i -lt $end; $i++) {
            if ($lines[$i] -match '^\s*VIPs\s*=\s*(\d{17})\s*$') { $existing += $Matches[1] }
        }
        $manual = @($existing | Where-Object { $managed -notcontains $_ })
        $want = @($SteamIds | Where-Object { $manual -notcontains $_ })
        # Rewrite the section's VIPs= lines: hand-added first, then supporters.
        for ($i = $end - 1; $i -gt $start; $i--) { if ($lines[$i] -match '^\s*VIPs\s*=') { $lines.RemoveAt($i) } }
        $insert = $start + 1
        foreach ($id in @($manual + $want)) { $lines.Insert($insert, "VIPs=$id"); $insert++ }
        $tmp = $GameIniPath + '.console-tmp'
        [System.IO.File]::WriteAllText($tmp, (($lines -join "`r`n") + "`r`n"), [Text.UTF8Encoding]::new($false))
        Move-Item -LiteralPath $tmp -Destination $GameIniPath -Force
        New-Item -ItemType Directory -Path $stateDir -Force | Out-Null
        [System.IO.File]::WriteAllText($stateFile, (ConvertTo-Json -InputObject @{ steamIds = @($want); at = (Get-Date).ToString('o') } -Compress), [Text.UTF8Encoding]::new($false))
        $queue = if ((Get-Content -LiteralPath $GameIniPath -Raw) -match '(?im)^\s*bQueueEnabled\s*=\s*true') { '' } else { ' Note: bQueueEnabled=true is not set, so the game has no queue to skip.' }
        return "Queue skip list saved: $($want.Count) supporter(s), $($manual.Count) hand-added VIP(s) kept (backup $(Split-Path -Leaf $backup)). Applies at the next restart.$queue"
    }

    # EventAI species keys (EventSquads.lua). Species that are off in packs are refused by the mod itself.
    $EventAiSpecies = @('rex', 'deino', 'omni', 'carno', 'allo', 'austro', 'beipi', 'cerato', 'diablo', 'dryo', 'galli',
        'herrera', 'hypsi', 'kentro', 'maia', 'ovi', 'pachy', 'ptera', 'stego', 'teno', 'trike', 'troodon')

    # EventAI reads one JSON line per command from its inbox and answers in a results file.
    function Invoke-EventAi {
        param([string[]]$Arguments, [switch]$Admin, [string]$JobId)
        foreach ($a in $Arguments) {
            if ($a -notmatch '^[A-Za-z0-9_]{1,40}$') { throw 'Rejected: invalid EventAI argument.' }
        }
        $id = 'console-' + $JobId
        $line = @{ id = $id; steam = $EventAiOwner; args = @($Arguments) }
        if ($Admin) {
            $dir = Join-Path $EventAiSaved 'SmartQueueAdmin'
            $sessionFile = Join-Path $dir 'session.txt'
            if (-not (Test-Path -LiteralPath $sessionFile)) { throw 'EventAI event control is not ready (no session). Is the EventAI mod loaded?' }
            $line.session = (Get-Content -LiteralPath $sessionFile -Raw).Trim()
            $inbox = Join-Path $dir 'inbox.ndjson'
            $results = Join-Path $dir 'results.ndjson'
        } else {
            $inbox = Join-Path $EventAiSaved 'inbox.ndjson'
            $results = Join-Path $ModsDir 'CommandBridge\Saved\results.ndjson'
        }
        $json = ConvertTo-Json -InputObject $line -Compress -Depth 3
        [System.IO.File]::AppendAllText($inbox, $json + "`n", [Text.UTF8Encoding]::new($false))
        $deadline = (Get-Date).AddSeconds(25)
        while ((Get-Date) -lt $deadline) {
            Start-Sleep -Seconds 1
            if (-not (Test-Path -LiteralPath $results)) { continue }
            $hit = Get-Content -LiteralPath $results -Tail 300 -ErrorAction SilentlyContinue |
                Where-Object { $_ -like ('*"id":"' + $id + '"*') } | Select-Object -Last 1
            if ($hit) {
                $r = $hit | ConvertFrom-Json
                if (-not $r.ok) { throw ('EventAI: ' + [string]$r.msg) }
                return ('EventAI: ' + [string]$r.msg)
            }
        }
        return 'Sent to EventAI; no reply within 25 seconds. Check the console again shortly.'
    }

    # New "!" chat lines since the last poll. Starts at the end of the log, so old
    # commands are never replayed, and starts over when the log is rotated.
    function Read-StaffChatLines {
        if (-not (Test-Path -LiteralPath $ChatLogPath)) { return @() }
        $item = Get-Item -LiteralPath $ChatLogPath
        $stamp = [string]$item.CreationTimeUtc.Ticks
        $fs = [System.IO.File]::Open($ChatLogPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read,
            ([System.IO.FileShare]::ReadWrite -bor [System.IO.FileShare]::Delete))
        try {
            $len = $fs.Length
            if ($script:chatOffset -lt 0) {
                $script:chatOffset = $len
                $script:chatFileStamp = $stamp
                return @()
            }
            if ($stamp -ne $script:chatFileStamp -or $len -lt $script:chatOffset) {
                $script:chatOffset = 0
                $script:chatFileStamp = $stamp
            }
            $count = [int][Math]::Min($len - $script:chatOffset, 2MB)
            if ($count -le 0) { return @() }
            $null = $fs.Seek($script:chatOffset, [System.IO.SeekOrigin]::Begin)
            $buf = New-Object byte[] $count
            $read = $fs.Read($buf, 0, $count)
            if ($read -le 0) { return @() }
            $lastNl = [Array]::LastIndexOf($buf, [byte]10, $read - 1)
            if ($lastNl -lt 0) {
                if ($read -ge 2MB) { $script:chatOffset += $read }
                return @()
            }
            $startOffset = $script:chatOffset
            $script:chatOffset += ($lastNl + 1)
            $text = [Text.Encoding]::UTF8.GetString($buf, 0, $lastNl + 1)
        } finally {
            $fs.Dispose()
        }
        $sha = [System.Security.Cryptography.SHA256]::Create()
        $lines = @()
        foreach ($raw in ($text -split "`n")) {
            $line = $raw.TrimEnd("`r")
            if ($line -notlike '*LogTheIsleChatData*') { continue }
            $m = [regex]::Match($line, $chatPattern)
            if (-not $m.Success) { continue }
            $hash = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes("$stamp|$startOffset|$line"))
            $lines += @{
                id = (($hash | ForEach-Object { $_.ToString('x2') }) -join '').Substring(0, 40)
                channel = $m.Groups['channel'].Value
                name = $m.Groups['name'].Value
                steamId = $m.Groups['steam'].Value
                message = $m.Groups['message'].Value
            }
            if ($lines.Count -ge 30) { break }
        }
        $sha.Dispose()
        return $lines
    }

    # AdminActions mod (v009+) reads one JSON line per call; fixed verbs only.
    # HerbiCare player messages (v0.8.1). The mod can't reach the chat box
    # itself, so it leaves {"steam":"...","text":"..."} lines for the agent.
    # v0.9.1: boss Rex appeared / died lines from EventAI pack 9.4 (Mods\EventAI\Saved\boss_events.ndjson).
    # v0.9.2: wild AI pack lines (type "wildgroup", EventAI pack 9.5) use the same file and route; the
    # website queues every event for HerbyBot's Discord events channel.
    # Each fresh line (under 2 minutes old) is announced in game with the RCON announcement (0x10) and posted
    # to the website (/boss-events) for the Discord alert and rewards. Only known fields are forwarded.
    function Send-BossEvents {
        $outbox = Join-Path $EventAiSaved 'boss_events.ndjson'
        $stash = $outbox + '.sending'
        if (-not (Test-Path -LiteralPath $stash)) {
            if (-not (Test-Path -LiteralPath $outbox)) { return 0 }
            Move-Item -LiteralPath $outbox -Destination $stash -Force
        }
        $lines = @(Get-Content -LiteralPath $stash -Encoding UTF8 -ErrorAction SilentlyContinue | Where-Object { $_ -match '\S' })
        $events = New-Object System.Collections.Generic.List[object]
        foreach ($line in ($lines | Select-Object -Last 10)) {
            try {
                $m = $line | ConvertFrom-Json
                $type = [string]$m.type
                $herd = $type -in @('herd_start', 'herd_kill', 'herd_escort', 'herd_arrived', 'herd_gone')
                if (-not $herd -and $type -notin @('appeared', 'died', 'wildgroup')) { continue }
                if ([string]$m.id -notmatch '^[\w-]{3,40}$') { continue }
                $at = 0L
                if (-not [long]::TryParse([string]$m.at, [ref]$at)) { continue }
                if (([DateTimeOffset]::UtcNow.ToUnixTimeSeconds() - $at) -gt 120) { continue }
                if ($herd) {
                    # v0.9.4: herd migration (EventAI pack 9.6). The mod shows its own in-game pop-ups, so no RCON announcement here.
                    $names = @([string]$m.species, [string]$m.from, [string]$m.to)
                    if (@($names | Where-Object { $_ -notmatch '^[A-Za-z ]{2,30}$' }).Count -gt 0) { continue }
                    $seq = 0
                    if (-not [int]::TryParse([string]$m.seq, [ref]$seq) -or $seq -lt 1) { continue }
                    $players = @(@($m.players) | ForEach-Object { [string]$_ } | Where-Object { $_ -match '^\d{17}$' } | Select-Object -First 20)
                    $events.Add(@{ type = $type; id = [string]$m.id; seq = $seq; at = $at; species = $names[0]; from = $names[1]; to = $names[2]; left = [int]$m.left; players = $players })
                    continue
                }
                $nearby = @(@($m.nearby) | ForEach-Object { [string]$_ } | Where-Object { $_ -match '^\d{17}$' } | Select-Object -First 20)
                if ($type -eq 'wildgroup') {
                    $species = [string]$m.species
                    $sizes = [string]$m.sizes
                    $count = 0
                    if ($species -notmatch '^[A-Za-z ]{2,30}$' -or $sizes -notmatch '^\d{1,3}(/\d{1,3}){0,5}$' -or -not [int]::TryParse([string]$m.count, [ref]$count) -or $count -lt 1 -or $count -gt 6) { continue }
                    $events.Add(@{ type = $type; id = [string]$m.id; at = $at; x = [double]$m.x; y = [double]$m.y; species = $species; count = $count; sizes = $sizes })
                    $text = 'WILD PACK SPOTTED! ' + $count + ' ' + $species + ' are on the hunt - stay alert.'
                } else {
                    $events.Add(@{ type = $type; id = [string]$m.id; at = $at; x = [double]$m.x; y = [double]$m.y; lived = [int]$m.lived; nearby = $nearby })
                    $text = if ($type -eq 'appeared') { 'BOSS REX HAS APPEARED! The Inferno Tyrant is hunting - bring friends.' } else { 'BOSS REX HAS FALLEN! Rewards go to everyone who was close.' }
                }
                try { $null = Invoke-HVRcon -Code 0x10 -Arguments $text } catch { Write-Warning ('Boss announce failed: ' + $_.Exception.GetType().Name) }
            } catch {
                Write-Warning ('Boss event skipped: ' + $_.Exception.GetType().Name)
            }
        }
        # the stash is removed before posting, so an announcement is never repeated if the website is down
        Remove-Item -LiteralPath $stash -Force -ErrorAction SilentlyContinue
        if ($events.Count -gt 0) {
            $null = Send-Json -Path '/boss-events' -Body @{ events = $events.ToArray() } # @($events) throws "Argument types do not match" in PowerShell 5.1
        }
        return $events.Count
    }

    function Send-HerbiCareMessages {
        $outbox = Join-Path $ModsDir 'HerbiCare\Saved\outbox.ndjson'
        $stash = $outbox + '.sending'
        if (-not (Test-Path -LiteralPath $stash)) {
            if (-not (Test-Path -LiteralPath $outbox)) { return 0 }
            Move-Item -LiteralPath $outbox -Destination $stash -Force
        }
        $lines = @(Get-Content -LiteralPath $stash -Encoding UTF8 -ErrorAction SilentlyContinue | Where-Object { $_ -match '\S' })
        Remove-Item -LiteralPath $stash -Force -ErrorAction SilentlyContinue
        $sent = 0
        foreach ($line in ($lines | Select-Object -Last 10)) {
            try {
                $m = $line | ConvertFrom-Json
                $steam = [string]$m.steam
                if ($steam -notmatch '^\d{17}$') { continue }
                # drop stale lines (e.g. left while the agent was stopped)
                $ts = 0L
                if ($null -ne $m.ts -and [long]::TryParse([string]$m.ts, [ref]$ts)) {
                    if (([DateTimeOffset]::UtcNow.ToUnixTimeSeconds() - $ts) -gt 120) { continue }
                }
                $text = ([string]$m.text) -replace '[\x00-\x1f\x7f]', ' ' -replace ',', ' -' -replace '\s+', ' '
                $text = $text.Trim()
                if (-not $text) { continue }
                if ($text.Length -gt 180) { $text = $text.Substring(0, 180) }
                $null = Invoke-HVRcon -Code 0x11 -Arguments "$steam,$text"
                $sent++
            } catch {
                Write-Warning ("HerbiCare message failed: " + $_.Exception.GetType().Name)
            }
        }
        return $sent
    }

    # v0.9.3: BodyDrop's existing "spawn <Species> x y z growth" verb (ground-traced from z=0).
    function Invoke-BodyDropCarcass {
        param([string]$Species, [string]$X, [string]$Y, [string]$Growth, [string]$JobId)
        if ($Species -notin @('Triceratops', 'Stegosaurus', 'Maiasaura', 'Tenontosaurus', 'Diabloceratops', 'Pachycephalosaurus')) { throw 'Rejected: carcass species not in the allowlist.' }
        foreach ($a in @($X, $Y)) { if ($a -notmatch '^-?\d{1,8}$') { throw 'Rejected: invalid position.' } }
        if ($Growth -notmatch '^(0\.\d{1,2}|1(\.0{1,2})?)$') { throw 'Rejected: invalid growth.' }
        $saved = Join-Path $ModsDir 'BodyDrop\Saved'
        if (-not (Test-Path -LiteralPath $saved)) { throw 'The BodyDrop mod is not installed.' }
        $id = 'loot-' + $JobId
        $line = @{ id = $id; steam = $EventAiOwner; args = @('spawn', $Species, $X, $Y, '0', $Growth) }
        $json = ConvertTo-Json -InputObject $line -Compress -Depth 3
        [System.IO.File]::AppendAllText((Join-Path $saved 'inbox.ndjson'), $json + "`n", [Text.UTF8Encoding]::new($false))
        $results = Join-Path $ModsDir 'CommandBridge\Saved\results.ndjson'
        $deadline = (Get-Date).AddSeconds(20)
        while ((Get-Date) -lt $deadline) {
            Start-Sleep -Milliseconds 700
            if (-not (Test-Path -LiteralPath $results)) { continue }
            $hit = Get-Content -LiteralPath $results -Tail 300 -ErrorAction SilentlyContinue |
                Where-Object { $_ -like ('*"id":"' + $id + '"*') } | Select-Object -Last 1
            if ($hit) {
                $r = $hit | ConvertFrom-Json
                if (-not $r.ok) { throw ('BodyDrop: ' + [string]$r.msg) }
                return ('BodyDrop: ' + [string]$r.msg)
            }
        }
        return 'Sent to BodyDrop; no reply within 20 seconds.'
    }

    function Invoke-AdminActions {
        param([string]$Steam, [string[]]$Arguments, [string]$JobId)
        $Steam = Assert-SteamId $Steam
        if ($Arguments[0] -notin @('teleport_to', 'unstuck', 'slay', 'teleport_point')) { throw 'Rejected: AdminActions verb not in the allowlist.' }
        if ($Arguments[0] -eq 'teleport_point') {
            if ($Arguments.Count -ne 4) { throw 'Rejected: teleport_point needs X Y Z.' }
            foreach ($a in $Arguments[1..3]) { if ($a -notmatch '^-?\d{1,8}$') { throw 'Rejected: invalid position.' } }
        } elseif ($Arguments.Count -gt 1) { $null = Assert-SteamId $Arguments[1] }
        if (-not (Test-Path -LiteralPath $AdminActionsSaved)) { throw 'The AdminActions mod is not installed.' }
        $id = 'staff-' + $JobId
        $line = @{ id = $id; ts = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds(); steam = $Steam; args = @($Arguments) }
        $json = ConvertTo-Json -InputObject $line -Compress -Depth 3
        [System.IO.File]::AppendAllText((Join-Path $AdminActionsSaved 'inbox.ndjson'), $json + "`n", [Text.UTF8Encoding]::new($false))
        $results = Join-Path $ModsDir 'CommandBridge\Saved\results.ndjson'
        $deadline = (Get-Date).AddSeconds(15)
        while ((Get-Date) -lt $deadline) {
            Start-Sleep -Milliseconds 700
            if (-not (Test-Path -LiteralPath $results)) { continue }
            $hit = Get-Content -LiteralPath $results -Tail 300 -ErrorAction SilentlyContinue |
                Where-Object { $_ -like ('*"id":"' + $id + '"*') } | Select-Object -Last 1
            if ($hit) {
                $r = $hit | ConvertFrom-Json
                if (-not $r.ok) { throw ('AdminActions: ' + [string]$r.msg) }
                return ('AdminActions: ' + [string]$r.msg)
            }
        }
        return 'Sent to AdminActions; no reply within 15 seconds.'
    }

    function Invoke-ConsoleAction {
        param([psobject]$Job)
        $p = $Job.params
        if ($null -eq $p) { $p = [pscustomobject]@{} }
        switch ([string]$Job.action) {
            'restart' {
                $name = [string]$taskNames['scheduled_restart']
                $state = Get-TaskState -Name $name
                if ($state -eq 'Missing' -or $state -eq 'Disabled') { throw "Restart task is $state; no change made." }
                if ($state -eq 'Running') { throw 'A restart is already counting down.' }
                Start-ScheduledTask -TaskName $name
                return 'Restart started: 10, 5 and 1 minute warnings, two verified saves, then the watchdog restarts the server (about 10 minutes).'
            }
            'restart_now' {
                # Instant restart: only when nobody is on. Starts the on-demand
                # "Hollow Valley Instant Restart" task (HollowValley-InstantRestart.ps1:
                # no warnings or 10-minute wait). That script checks the server is
                # empty again, runs the verified save, stops the game and waits for
                # the watchdog to relaunch it.
                $name = [string]$taskNames['scheduled_restart']
                if ((Get-TaskState -Name $name) -eq 'Running') { throw 'A restart is already counting down.' }
                $state = Get-TaskState -Name $InstantRestartTask
                if ($state -eq 'Missing' -or $state -eq 'Disabled') { throw "The instant restart task is $state on the VPS; no change made." }
                if ($state -eq 'Running') { throw 'An instant restart is already running.' }
                try { $online = Get-HVOnlineCount } catch { throw ('Not restarted: ' + $_.Exception.Message + ' Use Restart with warnings instead.') }
                if ($online -gt 0) { throw "Not restarted: $online player(s) online. Use Restart with warnings instead." }
                Start-ScheduledTask -TaskName $InstantRestartTask
                return 'Nobody online: instant restart started. Save, stop, then the watchdog brings the server back (about 2 minutes).'
            }
            'backup_saves' {
                $state = Get-TaskState -Name $SaveBackupTask
                if ($state -eq 'Missing' -or $state -eq 'Disabled') { throw "The save backup task is $state on the VPS; run Install-HollowValley-SaveBackup.ps1 first." }
                if ($state -eq 'Running') { throw 'A save backup is already running.' }
                Start-ScheduledTask -TaskName $SaveBackupTask
                return 'Save backup started. It saves the world, then copies player data (about a minute).'
            }
            'sync_vips' {
                return (Sync-SupporterVips -SteamIds @($p.steamIds | ForEach-Object { [string]$_ }))
            }
            'save' {
                & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $SaveScript
                if ($LASTEXITCODE -ne 0) { throw 'Save could not be confirmed by The Isle.' }
                return 'World save confirmed by The Isle.'
            }
            'announce' {
                $message = Assert-Text $p.message 200
                $null = Invoke-HVRcon -Code 0x10 -Arguments $message
                return 'Message sent to everyone.'
            }
            'wipe_corpses' {
                $null = Invoke-HVRcon -Code 0x13
                return 'Corpse wipe sent.'
            }
            'direct_message' {
                $steam = Assert-SteamId $p.steamId
                $message = Assert-Text $p.message 200
                $null = Invoke-HVRcon -Code 0x11 -Arguments "$steam,$message"
                return "Private message sent to $steam."
            }
            'kick' {
                $steam = Assert-SteamId $p.steamId
                $reason = (Assert-Text $p.reason 100) -replace ',', ' '
                $null = Invoke-HVRcon -Code 0x30 -Arguments "$steam,$reason"
                return "Kick sent for $steam."
            }
            'set_growth' {
                $v = Format-Number (Assert-Number $p.value 1 5)
                $saved = Set-GameIniValue -Key 'GrowthMultiplier' -Value $v
                $live = 'live change sent'
                try { $null = Invoke-HVRcon -Code 0x22 -Arguments $v } catch { $live = 'live change failed, applies after restart' }
                return "Growth set to ${v}x: $saved; $live."
            }
            'set_ai_density' {
                $v = Format-Number (Assert-Number $p.value 0 2)
                if ($p.liveOnly -eq $true) {
                    $null = Invoke-HVRcon -Code 0x92 -Arguments $v
                    return "AI density set to ${v} in the running game only."
                }
                $saved = Set-GameIniValue -Key 'AIDensity' -Value $v
                $live = 'live change sent'
                try { $null = Invoke-HVRcon -Code 0x92 -Arguments $v } catch { $live = 'live change failed, applies after restart' }
                return "AI density set to ${v}: $saved; $live."
            }
            'set_ai_spawning' {
                if ($p.enabled -isnot [bool]) { throw 'Rejected: invalid AI setting.' }
                $v = if ($p.enabled) { 'true' } else { 'false' }
                return ((Set-GameIniValue -Key 'bSpawnAI' -Value $v) + '; applies after the next restart.')
            }
            'set_ai_spawn_interval' {
                $v = [string][int](Assert-Number $p.seconds 10 600 -Integer)
                return ((Set-GameIniValue -Key 'AISpawnInterval' -Value $v) + '; applies after the next restart.')
            }
            'disable_ai_classes' {
                $classes = @(@($p.classes) | Where-Object { $_ })
                if ($classes.Count -gt 20) { throw 'Rejected: too many AI species.' }
                foreach ($c in $classes) { if ([string]$c -notmatch '^[A-Za-z]{2,32}$') { throw 'Rejected: invalid AI species.' } }
                $null = Invoke-HVRcon -Code 0x91 -Arguments (($classes | ForEach-Object { [string]$_ }) -join ',')
                if ($classes.Count -eq 0) { return 'All AI species allowed again (until the next restart).' }
                return ('Blocked AI species: ' + ($classes -join ', ') + ' (until the next restart).')
            }
            'wild_ai' {
                switch ([string]$p.mode) {
                    'on' { return Invoke-EventAi -Arguments @('wild', 'on') -JobId $Job.id }
                    'off' { return Invoke-EventAi -Arguments @('wild', 'off') -JobId $Job.id }
                    'status' { return Invoke-EventAi -Arguments @('wild', 'status') -JobId $Job.id }
                    'budget' {
                        $n = [string][int](Assert-Number $p.value 1 12 -Integer)
                        return Invoke-EventAi -Arguments @('wild', 'budget', $n) -JobId $Job.id
                    }
                    'flank' {
                        if ($p.enabled -isnot [bool]) { throw 'Rejected: invalid flank setting.' }
                        return Invoke-EventAi -Arguments @('wild', 'flank', $(if ($p.enabled) { 'on' } else { 'off' })) -JobId $Job.id
                    }
                    default { throw 'Rejected: unsupported wild AI setting.' }
                }
            }
            'aievent_start' {
                $seconds = [string]([int](Assert-Number $p.minutes 5 10 -Integer) * 60)
                $interval = [string][int](Assert-Number $p.interval 10 60 -Integer)
                $count = [string][int](Assert-Number $p.perWave 1 4 -Integer)
                $cap = [string][int](Assert-Number $p.cap 8 16 -Integer)
                $anchor = Assert-SteamId $p.anchorSteamId
                return Invoke-EventAi -Admin -Arguments @('eventstart', $seconds, $interval, $count, $cap, $anchor) -JobId $Job.id
            }
            'ai_spawn' {
                $species = [string]$p.species
                if ($species -notin ($EventAiSpecies + @('rexpack', 'raptors', 'carnopack', 'mix', 'herbs'))) { throw 'Rejected: species not in the allowlist.' }
                $anchorName = [string]$p.anchor
                if ($anchorName -notmatch '^[A-Za-z0-9]{1,20}$') { throw 'Rejected: invalid spawn point name.' }
                $count = [string][int](Assert-Number $p.count 1 6 -Integer)
                $growth = [string][int](Assert-Number $p.growth 25 100 -Integer)
                return Invoke-EventAi -Arguments @('anchorspawn', $species, $anchorName, $count, $growth) -JobId $Job.id
            }
            'aievent_status' { return Invoke-EventAi -Admin -Arguments @('eventstatus') -JobId $Job.id }
            'aievent_stop' { return Invoke-EventAi -Admin -Arguments @('eventstop') -JobId $Job.id }
            'aievent_killall' { return Invoke-EventAi -Arguments @('killall') -JobId $Job.id }
            'ai_boss' {
                # EventAI pack 9.3: protected SmartQueue verb (owner + session checked by the mod)
                switch ([string]$p.where) {
                    'player' { $target = Assert-SteamId $p.steamId }
                    'point' {
                        $target = [string]$p.anchor
                        if ($target -notmatch '^[A-Za-z0-9]{1,20}$') { throw 'Rejected: invalid spawn point name.' }
                    }
                    default { throw 'Rejected: unsupported boss target.' }
                }
                return Invoke-EventAi -Admin -Arguments @('bossspawn', $target) -JobId $Job.id
            }
            'loot_carcass' {
                $x = [string][int64](Assert-Number $p.x -10000000 10000000 -Integer)
                $y = [string][int64](Assert-Number $p.y -10000000 10000000 -Integer)
                $g = ([double](Assert-Number $p.growth 0.5 1)).ToString('0.00', [Globalization.CultureInfo]::InvariantCulture)
                return Invoke-BodyDropCarcass -Species ([string]$p.species) -X $x -Y $y -Growth $g -JobId $Job.id
            }
            'loot_guard' {
                # EventAI lootguard takes whole metres, "m" prefix for minus (args must be alphanumeric).
                $parts = foreach ($v in @($p.x, $p.y)) {
                    $m = [int64][math]::Round((Assert-Number $v -10000000 10000000) / 100)
                    if ($m -lt 0) { 'm' + [string](-$m) } else { [string]$m }
                }
                return Invoke-EventAi -Arguments @('lootguard', $parts[0], $parts[1]) -JobId $Job.id
            }
            'wild_groups' {
                # EventAI pack 9.5 wild groups: protected SmartQueue verb (owner + session checked by the mod)
                $mode = [string]$p.mode
                if ($mode -eq 'now') {
                    # one pack straight away, near the given player or (no player) a random one
                    $packArgs = @('wildgroup', 'now')
                    if ($p.steamId) { $packArgs += (Assert-SteamId $p.steamId) }
                    return Invoke-EventAi -Admin -Arguments $packArgs -JobId $Job.id
                }
                if ($mode -notin @('on', 'off', 'status')) { throw 'Rejected: unsupported wild packs setting.' }
                return Invoke-EventAi -Admin -Arguments @('wildgroup', $mode) -JobId $Job.id
            }
            'ai_species' {
                # !aispecies: which species may join packs and spawns. Runtime only, resets on restart.
                $mode = [string]$p.mode
                $key = [string]$p.species
                if ($key -and $key -notin $EventAiSpecies) { throw 'Rejected: species not in the allowlist.' }
                if ($mode -notin @('list', 'on', 'off', 'probe', 'ctrl')) { throw 'Rejected: unsupported species setting.' }
                if ($mode -notin @('list', 'probe') -and -not $key) { throw 'Rejected: choose a species.' }
                $speciesArgs = @('aispecies', $mode)
                if ($key) { $speciesArgs += $key }
                if ($mode -eq 'ctrl') {
                    $pick = [string]$p.controller
                    if ($pick -notmatch '^(auto|[1-9])$') { throw 'Rejected: controller must be auto or 1-9.' }
                    $speciesArgs += $pick
                }
                return Invoke-EventAi -Arguments $speciesArgs -JobId $Job.id
            }
            'deino_water' {
                # !deinowater (at a swimming player) and !deinoanchors
                switch ([string]$p.mode) {
                    'add' { return Invoke-EventAi -Arguments @('deinowater', (Assert-SteamId $p.steamId)) -JobId $Job.id }
                    'list' { return Invoke-EventAi -Arguments @('deinoanchors') -JobId $Job.id }
                    default { throw 'Rejected: unsupported Deino water setting.' }
                }
            }
            'spawn_point' {
                # EventAI pack 9.7: !aianchor add (at an online player) and clear
                $name = [string]$p.name
                if ($name -notmatch '^[A-Za-z0-9]{1,20}$') { throw 'Rejected: invalid spawn point name.' }
                switch ([string]$p.mode) {
                    'add' { return Invoke-EventAi -Arguments @('aianchor', 'add', $name, (Assert-SteamId $p.steamId)) -JobId $Job.id }
                    'clear' { return Invoke-EventAi -Arguments @('aianchor', 'clear', $name) -JobId $Job.id }
                    default { throw 'Rejected: unsupported spawn point setting.' }
                }
            }
            'ai_packs' {
                # EventAI pack 9.7: !aievent status, stop and list
                $mode = [string]$p.mode
                if ($mode -notin @('status', 'stop', 'list')) { throw 'Rejected: unsupported pack setting.' }
                return Invoke-EventAi -Arguments @('aievent', $mode) -JobId $Job.id
            }
            'ai_test' {
                # EventAI pack 9.7: !aitest next to an approved admin (the mod checks the admin list)
                $testArgs = @('aitest', (Assert-SteamId $p.steamId))
                switch ([string]$p.mode) {
                    'list' { $testArgs += 'list' }
                    'spawn' {
                        if ([string]$p.species -notin $EventAiSpecies) { throw 'Rejected: species not in the allowlist.' }
                        $testArgs += @('spawn', [string]$p.species, [string][int](Assert-Number $p.growth 25 100 -Integer))
                    }
                    'ability' {
                        if ([string]$p.ability -notmatch '^[A-Za-z0-9_]{3,40}$') { throw 'Rejected: invalid ability name.' }
                        $testArgs += [string]$p.ability
                    }
                    default { throw 'Rejected: unsupported ability test.' }
                }
                return Invoke-EventAi -Arguments $testArgs -JobId $Job.id
            }
            'herd_event' {
                # EventAI pack 9.6 herd migration: same protected inbox, same verbs as !herd in game
                $mode = [string]$p.mode
                if ($mode -notin @('start', 'stop', 'on', 'off', 'status')) { throw 'Rejected: unsupported herd setting.' }
                return Invoke-EventAi -Admin -Arguments @('herd', $mode) -JobId $Job.id
            }
            'deino_land' {
                $mode = [string]$p.mode
                if ($mode -notin @('on', 'off', 'status')) { throw 'Rejected: unsupported Deino land setting.' }
                return Invoke-EventAi -Arguments @('deinoland', $mode) -JobId $Job.id
            }
            'staff_teleport' {
                return Invoke-AdminActions -Steam $p.steamId -Arguments @('teleport_to', (Assert-SteamId $p.targetSteamId)) -JobId $Job.id
            }
            'staff_unstuck' { return Invoke-AdminActions -Steam $p.steamId -Arguments @('unstuck') -JobId $Job.id }
            'staff_slay' { return Invoke-AdminActions -Steam $p.steamId -Arguments @('slay') -JobId $Job.id }
            'teleport_point' {
                $x = [string][int64](Assert-Number $p.x -10000000 10000000 -Integer)
                $y = [string][int64](Assert-Number $p.y -10000000 10000000 -Integer)
                $z = [string][int64](Assert-Number $p.z -1000000 1000000 -Integer)
                return Invoke-AdminActions -Steam $p.steamId -Arguments @('teleport_point', $x, $y, $z) -JobId $Job.id
            }
            'grant_prime' { return Invoke-DinoStoragePrime -Steam $p.steamId -JobId $Job.id }
            'set_game_ini' { return Set-GameIniLines -ExpectHash ([string]$p.expectHash) -Changes @($p.changes) }
            'restore_game_ini' { return Restore-GameIni -Name ([string]$p.backup) }
            default { throw 'Action rejected: not in the local allowlist.' }
        }
    }

    function Invoke-ApprovedTaskAction {
        param([psobject]$Job)
        if ([string]$Job.target -eq 'console') {
            if (@(Get-Process 'TheIsleServer-Win64-Shipping' -ErrorAction SilentlyContinue).Count -ne 1) {
                throw 'Expected exactly one running game server; no changes made.'
            }
            if ([string]$Job.id -notmatch '^[0-9a-fA-F-]{36}$') { throw 'Rejected: invalid job id.' }
            $result = Invoke-ConsoleAction -Job $Job
            Write-ConsoleLog ("{0} ok: {1}" -f $Job.action, $result)
            return $result
        }
        if ([string]$Job.action -ne 'enable_start') {
            throw 'Action rejected: not in the local allowlist.'
        }
        $target = [string]$Job.target
        if ($target -notin @('command_bridge', 'combat_forwarder')) {
            throw 'Target rejected: not in the local allowlist.'
        }
        if (@(Get-Process 'TheIsleServer-Win64-Shipping' -ErrorAction SilentlyContinue).Count -ne 1) {
            throw 'Expected exactly one running game server; no changes made.'
        }
        if ($target -eq 'combat_forwarder') {
            $legacy = Get-TaskState -Name $taskNames['legacy_combat_forwarder']
            if ($legacy -ne 'Disabled' -and $legacy -ne 'Missing') {
                throw 'Legacy forwarder must be disabled; no changes made.'
            }
        }

        $name = [string]$taskNames[$target]
        $state = Get-TaskState -Name $name
        if ($state -eq 'Missing') { throw "Task is missing: $name" }
        if ($state -eq 'Disabled') {
            Enable-ScheduledTask -TaskName $name | Out-Null
        }
        if (-not (Find-RunningAgent -Target $target)) {
            $state = Get-TaskState -Name $name
            if ($state -ne 'Running') {
                Start-ScheduledTask -TaskName $name
            }
        }
        Start-Sleep -Seconds 2
        return ('{0}: task={1}; processDetected={2}' -f $name,(Get-TaskState -Name $name),(Find-RunningAgent -Target $target))
    }

    $mode = if ($AllowTaskWrites) { 'allowlisted task writes enabled' } else { 'read-only' }
    Write-Host "Hollow Valley management agent starting (outbound HTTPS; $mode)."
    while ($true) {
        try {
            $null = Send-Json -Path '/status' -Body (Get-Snapshot)
            if ($StatusOnly) {
                Write-Host 'Read-only status submitted.'
                break
            }

            if (-not $AllowTaskWrites) {
                Start-Sleep -Seconds $PollSeconds
                continue
            }
            try {
                $chat = @(Read-StaffChatLines)
                if ($chat.Count -gt 0) {
                    $null = Send-Json -Path '/staff-chat' -Body @{ lines = $chat }
                }
            } catch {
                Write-Warning ("Staff chat read failed: " + $_.Exception.GetType().Name)
            }
            try {
                $null = Send-HerbiCareMessages
            } catch {
                Write-Warning ("HerbiCare outbox failed: " + $_.Exception.GetType().Name)
            }
            try {
                $null = Send-BossEvents
            } catch {
                Write-Warning ("Boss events failed: " + $_.Exception.GetType().Name)
            }
            for ($jobRound = 0; $jobRound -lt 5; $jobRound++) {
                $next = Invoke-RestMethod -Uri ($apiBase + '/next') -Method Get -Headers $headers -TimeoutSec 15
                if ($null -eq $next.job) { break }
                $job = $next.job
                $resultState = 'failed'
                $resultMessage = 'Action not executed.'
                try {
                    $resultMessage = Invoke-ApprovedTaskAction -Job $job
                    $resultState = 'succeeded'
                } catch {
                    $resultMessage = $_.Exception.Message
                    Write-ConsoleLog ("{0} failed: {1}" -f $job.action, $resultMessage)
                }

                # Lost results become UNKNOWN, never automatically retried.
                $null = Send-Json -Path ("/jobs/$($job.id)/result") -Body @{
                    leaseToken = [string]$job.leaseToken
                    state = $resultState
                    message = $resultMessage
                }
                Write-Host "Job $($job.id) result sent: $resultState"
            }
        } catch {
            # Don't print secrets or HTTP request headers in operational logs.
            Write-Warning ("Management poll failed: " + $_.Exception.GetType().Name)
            if ($StatusOnly) { throw }
        }
        Start-Sleep -Seconds $PollSeconds
    }
} finally {
    if ($mutexHeld) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
