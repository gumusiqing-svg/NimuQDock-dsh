param([string]$Root = '')
$ErrorActionPreference = 'Stop'
# 找项目根：脚本所在目录有 app 或 snowluma-webui.cmd 就是根，否则向上一层
if (-not $Root) {
  $Root = $PSScriptRoot
  if (-not (Test-Path (Join-Path $Root 'app')) -and -not (Test-Path (Join-Path $Root 'snowluma-webui.cmd'))) { $Root = Split-Path -Parent $PSScriptRoot }
}
$log = Join-Path $Root 'autostart.log'
function W($m) { Add-Content -Path $log -Value ("[{0}] [inject] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) }

$slDir = Join-Path $Root "snowluma\pkg"
if (-not (Test-Path $slDir)) { W ('snowluma pkg not found: ' + $slDir); exit 1 }
$runtime = Join-Path $slDir "config\runtime.json"
$webuiCmd = Join-Path $Root "snowluma-webui.cmd"

$port = 5099
try {
  if (Test-Path $runtime) {
    $r = Get-Content $runtime -Raw | ConvertFrom-Json
    if ($r.webuiPort) { $port = [int]$r.webuiPort }
  }
} catch {}
$Base = "http://127.0.0.1:$port"

$user = ''; $pass = ''
try {
  if (Test-Path $webuiCmd) {
    $txt = Get-Content $webuiCmd -Raw
    if ($txt -match 'SNOW_USER=([^"\r\n]+)') { $user = $matches[1].Trim() }
    if ($txt -match 'SNOW_PASS=([^"\r\n]+)') { $pass = $matches[1].Trim() }
  }
} catch {}

try {
  if (-not $user -or -not $pass) { W 'no webui credentials (copy snowluma-webui.cmd.example to snowluma-webui.cmd)'; exit 1 }

  $body = @{ username = $user; password = $pass } | ConvertTo-Json
  $login = Invoke-RestMethod -Uri "$Base/api/login" -Method Post -ContentType 'application/json' -Body $body -TimeoutSec 10
  $tok = $login.token
  if (-not $tok) { $tok = $login.accessToken }
  if (-not $tok) { W 'login ok but no token'; exit 1 }
  $h = @{ Authorization = "Bearer $tok" }

  $procs = Invoke-RestMethod -Uri "$Base/api/processes" -Headers $h -TimeoutSec 10
  $list = $procs.list
  if (-not $list) { $list = $procs.processes }
  $found = 0
  foreach ($p in $list) {
    $name = [string]$p.name
    if ($name -notmatch 'QQ') { continue }
    $found++
    if ($p.injected -eq $true) { W ("QQ pid {0} already injected (uin {1})" -f $p.pid, $p.uin); continue }
    $rr = Invoke-RestMethod -Uri "$Base/api/processes/$($p.pid)/load" -Method Post -Headers $h -ContentType 'application/json' -Body '{}' -TimeoutSec 30
    W ("QQ pid {0} inject -> injected={1} connected={2}" -f $p.pid, $rr.injected, $rr.connected)
  }
  if ($found -eq 0) { W 'no QQ process found (login QQ first)' }
} catch {
  W ("inject failed: " + $_.Exception.Message)
  exit 1
}
