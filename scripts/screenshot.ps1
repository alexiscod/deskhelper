param([string]$Out = (Join-Path (Split-Path -Parent $PSScriptRoot) 'shots\tablet.png'))

# Grabs what the tablet is showing right now and saves it as a PNG on the PC.
# Handy for checking the layout without picking the tablet up.

$ErrorActionPreference = 'Stop'
$dir = Split-Path -Parent $Out
if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir | Out-Null }

# exec-out streams raw bytes, so the PNG arrives intact.
$proc = Start-Process -FilePath adb -ArgumentList 'exec-out', 'screencap', '-p' -NoNewWindow -Wait -PassThru -RedirectStandardOutput $Out
if ($proc.ExitCode -ne 0) { throw "adb screencap failed with exit code $($proc.ExitCode)" }
Write-Host "Saved $Out"
