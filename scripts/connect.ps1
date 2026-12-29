param(
  [int]$Port = 8080,
  [switch]$Watch,
  [switch]$NoLaunch
)

# Links the tablet to the Desk Companion server over USB.
#   1. Finds adb (on PATH, or in .\tools\platform-tools next to this project).
#   2. Waits for an authorized device.
#   3. adb reverse: the tablet's localhost:PORT becomes the PC's localhost:PORT.
#   4. Opens the page in the tablet's Chrome.
# With -Watch it keeps running and redoes steps 2-4 whenever the tablet
# reconnects, so a wobbly cable or a reboot heals itself.

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$url = "http://localhost:$Port/"

function Find-Adb {
  $cmd = Get-Command adb -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $local = Join-Path $root 'tools\platform-tools\adb.exe'
  if (Test-Path $local) { return $local }
  throw "adb.exe not found. Put Google's platform-tools folder at $root\tools\platform-tools, or add adb to PATH."
}

$adb = Find-Adb

function Get-DeviceState {
  $lines = & $adb devices 2>$null | Select-Object -Skip 1 | Where-Object { $_ -match '\S' }
  if (-not $lines) { return 'absent' }
  $parts = ($lines | Select-Object -First 1) -split '\s+'
  return $parts[1]   # device | unauthorized | offline
}

function Test-Reverse {
  $list = & $adb reverse --list 2>$null
  return [bool]($list | Where-Object { $_ -match "tcp:$Port\s+tcp:$Port" })
}

function Connect-Tablet {
  & $adb reverse "tcp:$Port" "tcp:$Port" | Out-Null
  Write-Host ("{0:HH:mm:ss}  reverse tcp:{1} ready" -f (Get-Date), $Port)
  if (-not $NoLaunch) {
    & $adb shell am start -a android.intent.action.VIEW -d $url com.android.chrome | Out-Null
    Write-Host ("{0:HH:mm:ss}  opened {1} on the tablet" -f (Get-Date), $url)
  }
}

$linked = $false
do {
  $state = Get-DeviceState
  switch ($state) {
    'device' {
      if (-not $linked -or -not (Test-Reverse)) {
        Connect-Tablet
        $linked = $true
      }
    }
    'unauthorized' {
      if ($linked -or -not $Watch) { Write-Host ("{0:HH:mm:ss}  tablet asks for permission: tap Allow on its screen" -f (Get-Date)) }
      $linked = $false
    }
    default {
      if ($linked -or -not $Watch) { Write-Host ("{0:HH:mm:ss}  no tablet on USB ({1})" -f (Get-Date), $state) }
      $linked = $false
    }
  }
  if ($Watch) { Start-Sleep -Seconds 3 }
} while ($Watch)

if (-not $Watch -and -not $linked) { exit 1 }
