$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$reportPath = Join-Path $repoRoot 'experience-manager-validation-report.txt'
$results = New-Object System.Collections.Generic.List[string]
$failed = $false

$results.Add('提库 PWA 独立体验管理器 — 本机合成验证报告')
$results.Add('时间：' + (Get-Date).ToString('yyyy-MM-dd HH:mm:ss zzz'))
$results.Add('PowerShell：' + $PSVersionTable.PSVersion.ToString())
$results.Add('操作系统：' + [System.Environment]::OSVersion.VersionString)

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  $results.Add('')
  $results.Add('[FAIL] 未找到 Node.js；要求 Node.js 22 或更高版本。')
  $failed = $true
} else {
  $nodeVersion = (& node --version 2>&1 | Out-String).Trim()
  $results.Add('Node.js：' + $nodeVersion)

  try {
    $sha = (& git -C $repoRoot rev-parse HEAD 2>&1 | Out-String).Trim()
    if ($LASTEXITCODE -ne 0) { $sha = '无法读取（当前目录可能不是 Git 工作区）' }
  } catch { $sha = '无法读取' }
  $results.Add('Git SHA：' + $sha)

  $checks = @(
    @{ Name = '管理器语法检查'; Args = @('--check', (Join-Path $PSScriptRoot 'experience-manager.mjs')) },
    @{ Name = '主合成测试脚本语法检查'; Args = @('--check', (Join-Path $PSScriptRoot 'experience-manager.test.mjs')) },
    @{ Name = '分支参数测试脚本语法检查'; Args = @('--check', (Join-Path $PSScriptRoot 'experience-manager-branch.test.mjs')) },
    @{ Name = '分支参数测试'; Args = @((Join-Path $PSScriptRoot 'experience-manager-branch.test.mjs')) },
    @{ Name = '独立体验管理器合成测试'; Args = @((Join-Path $PSScriptRoot 'experience-manager.test.mjs')) }
  )

  foreach ($check in $checks) {
    $results.Add('')
    $results.Add('[' + $check.Name + ']')
    try {
      $argsForCheck = $check.Args
      $outputLines = & node $argsForCheck 2>&1
      $exitCode = $LASTEXITCODE
      foreach ($line in $outputLines) { $results.Add([string]$line) }
      $results.Add('退出码：' + $exitCode)
      if ($exitCode -ne 0) { $failed = $true; $results.Add('结果：FAIL') }
      else { $results.Add('结果：PASS') }
    } catch {
      $results.Add('执行异常：' + $_.Exception.Message)
      $results.Add('结果：FAIL')
      $failed = $true
    }
  }
}

$results.Add('')
if ($failed) { $results.Add('总结果：FAIL — 未通过本机合成验证。') }
else { $results.Add('总结果：PASS — 五项语法与合成测试全部通过。') }
$results.Add('说明：本报告只记录合成测试；未启动 PWA、未访问正式数据、未修改现有项目目录。')

[System.IO.File]::WriteAllText($reportPath, ($results -join [Environment]::NewLine) + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding($false)))
Write-Output ('报告已生成：' + $reportPath)
if ($failed) { exit 1 } else { exit 0 }
