# Install or run the independent Windows dispatch scheduler.
# Uses the existing GitHub CLI login, never embeds or prints a token.
[CmdletBinding()]
param([switch]$Run, [string]$GhPath)
$ErrorActionPreference = 'Stop'
$repo = 'AdkAugenblick/adkaugenblick.github.io'
$workflow = 'wetterfrosch.yml'
$homeDir = Join-Path $env:LOCALAPPDATA 'AdirondackAugenblick\Wetterfrosch'
New-Item -ItemType Directory -Path $homeDir -Force | Out-Null
$log = Join-Path $homeDir 'scheduler.log'
function Write-Log([string]$message) {
    Add-Content -LiteralPath $log -Value ("{0:o} {1}" -f [DateTimeOffset]::UtcNow,$message)
}
if (-not $GhPath) {
    $cmd = Get-Command gh.exe -ErrorAction SilentlyContinue
    if (-not $cmd) { throw 'GitHub CLI (gh.exe) must be installed and authenticated on this computer.' }
    $GhPath = $cmd.Source
}
function Get-Observation {
    $raw = & $GhPath api "repos/$repo/contents/wetterfrosch/data/latest.json?ref=main" --jq .content
    if ($LASTEXITCODE -ne 0) { throw 'Unable to read station observation from GitHub.' }
    $json = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(($raw -join ''))) | ConvertFrom-Json
    return [DateTimeOffset]::Parse($json.observed_at)
}
$alarm = Join-Path $homeDir 'ALARM.txt'
if ($Run) {
    try {
        $observed = Get-Observation
        $now = [DateTimeOffset]::UtcNow
        # Allow four minutes for the quarter-hour WeatherLink observation to become available.
        $expected = [DateTimeOffset]::FromUnixTimeSeconds([long]([Math]::Floor($now.AddMinutes(-4).ToUnixTimeSeconds()/900)*900))
        if ($observed -ge $expected -and $observed -le $now.AddMinutes(5) -and ($now-$observed).TotalMinutes -le 20) {
            Remove-Item -LiteralPath $alarm -ErrorAction SilentlyContinue
            Write-Log 'Observation fresh; no dispatch needed.'
            exit 0
        }
        $active = @()
        try {
            $runs = & $GhPath run list --repo $repo --workflow $workflow --branch main --limit 10 --json status
            if ($LASTEXITCODE -ne 0) { throw 'Run status unavailable.' }
            $active = @(($runs -join '') | ConvertFrom-Json | Where-Object { $_.status -in @('queued','in_progress','pending','waiting','requested') })
        } catch { Write-Log 'Run status unavailable; collector concurrency protects dispatch.' }
        if ($active.Count -eq 0) {
            & $GhPath workflow run $workflow --repo $repo --ref main
            if ($LASTEXITCODE -ne 0) { throw 'Collector dispatch failed.' }
            Write-Log 'Collector dispatch accepted; verifying observation.'
        } else { Write-Log 'Collector already active; verifying observation.' }
        for ($i=0; $i -lt 8; $i++) {
            Start-Sleep -Seconds 10
            $fresh = Get-Observation
            $check = [DateTimeOffset]::UtcNow
            if ($fresh -ge $expected -and $fresh -le $check.AddMinutes(5) -and ($check-$fresh).TotalMinutes -le 20) {
                Remove-Item -LiteralPath $alarm -ErrorAction SilentlyContinue
                Write-Log ("Recovery verified: " + $fresh.ToString('o'))
                exit 0
            }
        }
        throw 'Recovery not yet verified; next five-minute check will retry.'
    } catch {
        $message = "Wetterfrosch: " + $_.Exception.Message
        Write-Log ("ERROR: " + $message)
        Set-Content -LiteralPath $alarm -Value ("{0:o} {1}" -f [DateTimeOffset]::UtcNow,$message)
        exit 1
    }
}
& $GhPath auth status
if ($LASTEXITCODE -ne 0) { throw 'Sign into the existing GitHub account using gh auth login before installation.' }
$target = Join-Path $homeDir 'Install-WetterfroschScheduler.ps1'
if ($PSCommandPath -ne $target) { Copy-Item -LiteralPath $PSCommandPath -Destination $target -Force }
# Independent five-minute freshness checks, aligned to :04/:09/:14 etc.
$now = Get-Date
$first = $now.Date.AddMinutes(4 + 5*[Math]::Ceiling(($now.TimeOfDay.TotalMinutes-4)/5))
if ($first -le $now) { $first = $first.AddMinutes(5) }
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "{0}" -Run -GhPath "{1}"' -f $target,$GhPath)
$trigger = New-ScheduledTaskTrigger -Once -At $first -RepetitionInterval (New-TimeSpan -Minutes 5)
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$logon = New-ScheduledTaskTrigger -AtLogOn -User $user
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 3) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName 'AdirondackAugenblick-Wetterfrosch' -Action $action -Trigger @($trigger,$logon) -Principal $principal -Settings $settings -Description 'Check freshness every five minutes, dispatch only when needed, and verify recovery independently of GitHub cron.' -Force | Out-Null
Start-ScheduledTask -TaskName 'AdirondackAugenblick-Wetterfrosch'
Write-Output "Installed for $user (runs while signed in). Log: $log"
