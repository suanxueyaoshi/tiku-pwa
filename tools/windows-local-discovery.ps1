[CmdletBinding()]
param(
  [string]$ProjectRoot = (Split-Path -Parent $PSScriptRoot)
)

$ErrorActionPreference = 'Stop'
$allowed = @('DATA_DIR','STATE_FILE','DB_FILE','STORE','PGLITE_DIR','API_PORT','WEB_PORT','IDLE_MIN')
$rootItem = Get-Item -LiteralPath $ProjectRoot -Force
if (-not $rootItem.PSIsContainer) { throw 'ProjectRoot 必须是项目目录。' }
$project = $rootItem.FullName

function Get-SafePathInfo([string]$Value) {
  if ([string]::IsNullOrWhiteSpace($Value)) {
    return [ordered]@{ configured = $false; absolute = $false; exists = $false; type = 'not-configured' }
  }
  $expanded = [Environment]::ExpandEnvironmentVariables($Value.Trim())
  $isAbsolute = [IO.Path]::IsPathRooted($expanded)
  if (-not $isAbsolute) {
    return [ordered]@{ configured = $true; absolute = $false; exists = $false; type = 'relative-or-unresolved'; value = $expanded }
  }
  try {
    $item = Get-Item -LiteralPath $expanded -Force -ErrorAction Stop
    $type = if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { 'reparse-point-not-followed' }
      elseif ($item.PSIsContainer) { 'directory' } else { 'file' }
    return [ordered]@{ configured = $true; absolute = $true; exists = $true; type = $type; fullName = $item.FullName; length = if ($item.PSIsContainer) { $null } else { $item.Length } }
  } catch {
    return [ordered]@{ configured = $true; absolute = $true; exists = $false; type = 'not-found-or-inaccessible'; fullName = $expanded }
  }
}

$configPath = Join-Path $project 'tiku-local.config.json'
$configValues = [ordered]@{}
$unknownConfigKeys = @()
$configStatus = 'absent'
if (Test-Path -LiteralPath $configPath -PathType Leaf) {
  try {
    $configObject = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
    foreach ($property in $configObject.PSObject.Properties) {
      if ($allowed -contains $property.Name) { $configValues[$property.Name] = [string]$property.Value }
      else { $unknownConfigKeys += $property.Name }
    }
    $configStatus = 'read'
  } catch {
    $configStatus = 'invalid-json-or-unreadable'
  }
}

$environment = [ordered]@{}
foreach ($scope in @('Process','User','Machine')) {
  $values = [ordered]@{}
  foreach ($key in $allowed) {
    $value = [Environment]::GetEnvironmentVariable($key, $scope)
    if (-not [string]::IsNullOrWhiteSpace($value)) { $values[$key] = $value }
  }
  $environment[$scope] = $values
}

$launcherAssignments = @()
foreach ($fileName in @('start-tiku.cmd','start-tiku-server.cmd','start-sync-backend.cmd')) {
  $filePath = Join-Path $project $fileName
  if (Test-Path -LiteralPath $filePath -PathType Leaf) {
    foreach ($line in (Get-Content -LiteralPath $filePath -ErrorAction SilentlyContinue)) {
      if ($line -match '^\s*set\s+"?(DATA_DIR|STATE_FILE|DB_FILE|STORE|PGLITE_DIR)\s*=\s*(.*?)"?\s*$') {
        $launcherAssignments += [ordered]@{ file = $fileName; key = $Matches[1]; value = $Matches[2] }
      }
    }
  }
}

$candidates = @()
foreach ($source in @(
  @{ name='project-config'; values=$configValues },
  @{ name='process-environment'; values=$environment.Process },
  @{ name='user-environment'; values=$environment.User },
  @{ name='machine-environment'; values=$environment.Machine }
)) {
  if ($source.values.Contains('DATA_DIR')) {
    $value = [string]$source.values['DATA_DIR']
    $candidates += [ordered]@{ source=$source.name; value=$value; inspection=(Get-SafePathInfo $value) }
  }
}
if ($candidates.Count -eq 0) {
  $defaultData = Join-Path $project 'server\data'
  $candidates += [ordered]@{ source='application-default-only-not-confirmed-active'; value=$defaultData; inspection=(Get-SafePathInfo $defaultData) }
}

$storeValues = @()
foreach ($source in @(
  @{ name='project-config'; values=$configValues },
  @{ name='process-environment'; values=$environment.Process },
  @{ name='user-environment'; values=$environment.User },
  @{ name='machine-environment'; values=$environment.Machine }
)) {
  if ($source.values.Contains('STORE')) {
    $storeValues += [ordered]@{ source=$source.name; value=[string]$source.values['STORE'] }
  }
}
$storeAssessment = if ($storeValues.Count -eq 0) {
  'no-visible-override; application-code-default-is-sqlite; running-process-mode-not-confirmed'
} elseif (($storeValues.value | Select-Object -Unique).Count -gt 1) {
  'conflicting-values; running-process-mode-not-confirmed'
} else {
  'visible-override-found; running-process-mode-not-confirmed'
}

$processes = @()
try {
  $nodeProcesses = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction Stop
  foreach ($process in $nodeProcesses) {
    $command = [string]$process.CommandLine
    if ($command -match 'server[\\/]+src[\\/]+app\.js') {
      $processes += [ordered]@{ processId=$process.ProcessId; role='sync-backend'; commandLineOmitted=$true }
    } elseif ($command -match 'tools[\\/]+dev-server\.mjs') {
      $processes += [ordered]@{ processId=$process.ProcessId; role='pwa-web-server'; commandLineOmitted=$true }
    }
  }
} catch {
  $processes = @([ordered]@{ status='process-query-unavailable' })
}

$listeners = @()
try {
  foreach ($port in @(5177,8787)) {
    foreach ($connection in (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue)) {
      $listeners += [ordered]@{ port=$port; processId=$connection.OwningProcess }
    }
  }
} catch {
  $listeners = @([ordered]@{ status='listener-query-unavailable' })
}

$report = [ordered]@{
  schemaVersion = 1
  generatedAt = (Get-Date).ToString('o')
  projectRoot = $project
  readOnlyDiscovery = $true
  dataFilesOpened = $false
  dataFilesHashed = $false
  applicationConfig = [ordered]@{ status=$configStatus; allowedValues=$configValues; unknownFieldNamesOnly=$unknownConfigKeys }
  environmentScopes = $environment
  launcherAssignments = $launcherAssignments
  dataDirectoryCandidates = $candidates
  storeAssessment = $storeAssessment
  visibleStoreValues = $storeValues
  runningTikuProcesses = $processes
  listeningPorts = $listeners
  importantLimit = 'Windows does not expose another process environment through this read-only inventory; current process settings do not prove what an already-running Node process inherited.'
  nextStep = 'Review this local report to confirm the active DATA_DIR and STORE before running the data inventory. This script does not scan or open user data.'
}

$outFile = Join-Path ([IO.Path]::GetTempPath()) ('tiku-local-discovery-' + [guid]::NewGuid().ToString('N') + '.json')
$json = $report | ConvertTo-Json -Depth 12
[IO.File]::WriteAllText($outFile, $json, (New-Object System.Text.UTF8Encoding($false)))
foreach ($candidate in $candidates) {
  Write-Output ('DATA_DIR_CANDIDATE=' + $candidate.source + '|' + $candidate.value + '|' + $candidate.inspection.type)
}
foreach ($entry in $storeValues) {
  Write-Output ('STORE_CANDIDATE=' + $entry.source + '|' + $entry.value)
}
foreach ($process in $processes) {
  if ($process.processId) { Write-Output ('TIKU_PROCESS=' + $process.role + '|PID=' + $process.processId) }
}
foreach ($listener in $listeners) {
  if ($listener.port) { Write-Output ('LISTENING_PORT=' + $listener.port + '|PID=' + $listener.processId) }
}
Write-Host '本机环境只读盘点完成。没有打开、读取或哈希任何数据文件。'
Write-Output ('REPORT_PATH=' + $outFile)
Write-Host ('本地报告：' + $outFile)
Write-Host ('项目目录：' + $project)
Write-Host ('发现数据目录候选：' + $candidates.Count)
Write-Host ('发现提库 Node 进程：' + @($processes | Where-Object { $_.processId }).Count)
Write-Host ('STORE 判断：' + $storeAssessment)
Write-Host '注意：必须先核实正在运行进程的实际数据目录与存储模式，不能仅凭默认值认定。'
