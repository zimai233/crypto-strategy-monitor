$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (-not $node) {
  $node = Get-ChildItem -Path 'C:\Program Files\WindowsApps\OpenAI.CodexPrimaryRuntime*\dependencies\node\bin\node.exe' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName
}
if (-not $node) { throw 'Install Node.js 24 LTS first.' }
$origin = 'http://127.0.0.1:8787/'
$local = Join-Path $root '.local'
New-Item -ItemType Directory -Path $local -Force | Out-Null
if (Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue) { throw 'Port 8787 already in use. Check the existing process first.' }
$proxy = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
$prior = $env:HTTPS_PROXY
try {
  if ($proxy.ProxyEnable -and $proxy.ProxyServer -match '^(127\.0\.0\.1|localhost):[0-9]+$') {
    $env:HTTPS_PROXY = "http://$($proxy.ProxyServer)"
  }
  $job = Start-Process -FilePath $node -ArgumentList '--use-env-proxy','server.cjs' -WorkingDirectory $root -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $local 'server.log') -RedirectStandardError (Join-Path $local 'error.log')
  Start-Sleep -Seconds 2
  if ($job.HasExited) { throw 'Start failed. See .local/error.log.' }
  Set-Content -LiteralPath (Join-Path $local 'server.pid') -Value $job.Id
  Write-Output "Radar running at $origin PID $($job.Id)"
} finally { $env:HTTPS_PROXY = $prior }
