param([string]$root = '')
# 看护：桥接在跑、但没连上协议端时，重启桥接
if (Test-Path (Join-Path $PSScriptRoot "napcat-login.lock")) {
  Add-Content -Path (Join-Path $PSScriptRoot "autostart.log") -Value ("[{0}] login lock present, skip bridge restart" -f (Get-Date))
  exit 0
}
$ErrorActionPreference = 'SilentlyContinue'
if (-not $root) { $root = $PSScriptRoot }
$appDir = if (Test-Path (Join-Path $root 'app\src\main.js')) { Join-Path $root 'app' } else { $root }
$tokFile = Join-Path $appDir 'state\console-token'
if (-not (Test-Path $tokFile)) { exit 0 }
$tok = (Get-Content $tokFile -Raw).Trim()
if (-not $tok) { exit 0 }

try {
  $s = Invoke-RestMethod -Uri 'http://127.0.0.1:3100/api/status' -Headers @{ Authorization = "Bearer $tok" } -TimeoutSec 5
} catch { exit 0 }

if ($s.napcatConnected -eq $true) { exit 0 }

Write-Output 'bridge up but protocol side disconnected -> restart bridge'
  $line = netstat -ano | Select-String ':3100\s+.*LISTENING'
if ($line) {
  $procId = [int](($line[0].ToString().Trim() -split '\s+')[-1])
  Stop-Process -Id $procId -Force
  Start-Sleep -Seconds 2
}
$vbs = Join-Path $root 'run-bridge.vbs'
if (Test-Path $vbs) {
  Start-Process -FilePath 'wscript.exe' -ArgumentList '//nologo', $vbs -WindowStyle Hidden
} else {
  Start-Process -FilePath (Join-Path $root 'start-bridge.bat') -WindowStyle Hidden
}
