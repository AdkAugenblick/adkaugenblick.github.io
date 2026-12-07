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
if ($Run) {
    try {
        $raw = & $GhPath api "repos/$repo/contents/wetterfrosch/data/latest.json?ref=main" --jq .content
        if ($LASTEXITCODE -ne 0) { throw 'Unable to read the station observation from GitHub.' }
        $json = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(($raw -join ''))) | ConvertFrom-Json
        $observed = [DateTimeOffset]::Parse($json.observed_at)
        $now = [DateTimeOffset]::UtcNow
        $quarter = [DateTimeOffset]::FromUnixTimeSeconds([long]([Math]::Floor($now.ToUnixTimeSeconds()/900)*900))
        if ($observed -ge $quarter -and $observed -le $now.AddMinutes(5)) { Write-Log 'Current quarter already collected; no duplicate.'; exit 0 }
        $runs = & $GhPath run list --repo $repo --workflow $workflow --branch main --limit 10 --json status
        if ($LASTEXITCODE -ne 0) { throw 'Unable to inspect active collector runs.' }
        $active = @(($runs -join '') | ConvertFrom-Json | Where-Object { $_.status -in @('queued','in_progress','pending','waiting','requested') })
        if ($active.Count -gt 0) { Write-Log 'Collector already running; no duplicate.'; exit 0 }
        & $GhPath workflow run $workflow --repo $repo --ref main
        if ($LASTEXITCODE -ne 0) { throw 'Collector dispatch failed.' }
        Write-Log 'Collector dispatch accepted; completion is checked separately by the recovery watchdog.'
    } catch {
        Write-Log ("ERROR: " + $_.Exception.Message)
        exit 1
    }
    exit 0
}
& $GhPath auth status
if ($LASTEXITCODE -ne 0) { throw 'Sign into the existing GitHub account using gh auth login before installation.' }
$target = Join-Path $homeDir 'Install-WetterfroschScheduler.ps1'
if ($PSCommandPath -ne $target) { Copy-Item -LiteralPath $PSCommandPath -Destination $target -Force }
# Repeating Task Scheduler trigger, aligned to :04/:19/:34/:49.
$now = Get-Date
$first = $now.Date.AddMinutes(4 + 15*[Math]::Ceiling(($now.TimeOfDay.TotalMinutes-4)/15))
if ($first -le $now) { $first = $first.AddMinutes(15) }
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "{0}" -Run -GhPath "{1}"' -f $target,$GhPath)
$trigger = New-ScheduledTaskTrigger -Once -At $first -RepetitionInterval (New-TimeSpan -Minutes 15)
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$logon = New-ScheduledTaskTrigger -AtLogOn -User $user
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 3) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName 'AdirondackAugenblick-Wetterfrosch' -Action $action -Trigger @($trigger,$logon) -Principal $principal -Settings $settings -Description 'Dispatch the existing Wetterfrosch collector every 15 minutes, independent of GitHub cron.' -Force | Out-Null
Start-ScheduledTask -TaskName 'AdirondackAugenblick-Wetterfrosch'
Write-Output "Installed for $user (runs while signed in). Log: $log"
