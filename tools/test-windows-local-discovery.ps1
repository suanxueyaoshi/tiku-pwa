$ErrorActionPreference = 'Stop'
$scriptPath = Join-Path $PSScriptRoot 'windows-local-discovery.ps1'
$temp = Join-Path ([IO.Path]::GetTempPath()) ('tiku-discovery-test-' + [guid]::NewGuid().ToString('N'))
$oldData = [Environment]::GetEnvironmentVariable('DATA_DIR','Process')
$oldStore = [Environment]::GetEnvironmentVariable('STORE','Process')
try {
  $project = Join-Path $temp 'project'
  $data = Join-Path $temp 'synthetic-data'
  New-Item -ItemType Directory -Path (Join-Path $project 'server\data') -Force | Out-Null
  New-Item -ItemType Directory -Path $data -Force | Out-Null
  Set-Content -LiteralPath (Join-Path $project 'tiku-local.config.json') -Value '{"API_PORT":8787,"AI_SETUP_KEK":"DISCOVERY-SECRET-MUST-NOT-LEAK"}' -Encoding UTF8
  Set-Content -LiteralPath (Join-Path $project 'start-sync-backend.cmd') -Value '@echo off' -Encoding ASCII
  [Environment]::SetEnvironmentVariable('DATA_DIR',$data,'Process')
  [Environment]::SetEnvironmentVariable('STORE','pglite','Process')

  $output = & $scriptPath -ProjectRoot $project 2>&1
  $line = $output | ForEach-Object { [string]$_ } | Where-Object { $_ -match '^REPORT_PATH=' } | Select-Object -First 1
  if (-not $line) { throw 'Discovery report path was not printed.' }
  $reportPath = $line -replace '^REPORT_PATH=',''
  if (-not (Test-Path -LiteralPath $reportPath -PathType Leaf)) { throw 'Discovery report file was not created.' }
  $json = Get-Content -LiteralPath $reportPath -Raw -Encoding UTF8
  $report = $json | ConvertFrom-Json
  if ($report.readOnlyDiscovery -ne $true) { throw 'readOnlyDiscovery flag missing.' }
  if ($report.dataFilesOpened -ne $false -or $report.dataFilesHashed -ne $false) { throw 'Discovery must not open or hash data files.' }
  if ($report.storeAssessment -notmatch 'visible-override-found') { throw 'STORE override was not detected.' }
  if (-not ($report.visibleStoreValues | Where-Object { $_.value -eq 'pglite' })) { throw 'Visible STORE value missing.' }
  if ($json.Contains('DISCOVERY-SECRET-MUST-NOT-LEAK')) { throw 'Unknown config field value leaked.' }
  if (-not ($report.applicationConfig.unknownFieldNamesOnly -contains 'AI_SETUP_KEK')) { throw 'Unknown field name should be reported without its value.' }
  if (-not ($report.dataDirectoryCandidates | Where-Object { $_.value -eq $data })) { throw 'DATA_DIR candidate missing.' }
  if (-not ($output | ForEach-Object { [string]$_ } | Where-Object { $_ -like ('DATA_DIR_CANDIDATE=*|' + $data + '|*') })) { throw 'Safe DATA_DIR console summary missing.' }
  if (-not ($output | ForEach-Object { [string]$_ } | Where-Object { $_ -eq 'STORE_CANDIDATE=process-environment|pglite' })) { throw 'Safe STORE console summary missing.' }
  Remove-Item -LiteralPath $reportPath -Force
  Write-Host 'Windows local discovery synthetic tests passed.'
} finally {
  [Environment]::SetEnvironmentVariable('DATA_DIR',$oldData,'Process')
  [Environment]::SetEnvironmentVariable('STORE',$oldStore,'Process')
  if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp -Recurse -Force }
}
