$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$listener = Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue
if ($listener) {
  $oldPid = [int](Get-Content -LiteralPath (Join-Path $root '.local\server.pid') -Raw)
  $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$oldPid"
  if (@($listener).Count -ne 1 -or $listener.OwningProcess -ne $oldPid -or $proc.Name -ne 'node.exe' -or $proc.CommandLine -notmatch 'use-env-proxy server\.cjs') {
    throw 'Port 8787 is not owned by this project. No process was stopped.'
  }
  $origin = 'http://127.0.0.1:8787'
  $state = Invoke-RestMethod "$origin/pilot" -Method Post -Headers @{Origin=$origin;'X-Radar'='1'} -ContentType application/json -Body '{"cmd":"state"}' -TimeoutSec 5
  if (!$state.live -or !$state.paper -or $state.busy.Count -or $state.ai -or $state.binance) { throw 'Clear saved keys and wait for idle state before restarting.' }
  foreach ($account in @($state.live,$state.paper)) {
    if ($account.enabled -or $account.position -or $account.positions.Count) { throw 'Active task or position. Restart cancelled.' }
  }
  Stop-Process -Id $oldPid
  Start-Sleep -Seconds 1
}
& (Join-Path $root 'start-local.ps1')
