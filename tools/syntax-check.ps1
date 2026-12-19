# 【已停用 / 仅供 Windows 手工排查】2026-11-13 起 CI 与 npm run check 统一走 tools/check-syntax.mjs（纯 Node 跨平台）。
# 原因：GitHub Actions 的 ubuntu-latest 没有 powershell，调用这个文件会让 CI 第一步就挂。
# 这个脚本保留着给本机手工用，不要再让 check.mjs 调它。
# 语法检查：对 src/ 与 tools/ 下每个 js/mjs 跑 node --check
# 用法：powershell -NoProfile -ExecutionPolicy Bypass -File tools\syntax-check.ps1
# 注意（踩过的坑）：PowerShell 5.1 用 2>&1 接 node 的 stderr 会变成 NativeCommandError；
# 若 ErrorActionPreference=Stop，脚本会在第一个报错处直接中断，看上去像"全通过"。
# 所以这里用 Continue，并逐个文件判断 $LASTEXITCODE。
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')

$files = Get-ChildItem -Recurse -File (Join-Path $root 'src'), (Join-Path $root 'tools') |
  Where-Object { $_.Extension -in '.js', '.mjs' } | Sort-Object FullName

$bad = @()
foreach ($f in $files) {
  $out = & node --check $f.FullName 2>&1 | Out-String
  if ($LASTEXITCODE -ne 0) {
    $rel = $f.FullName.Replace($root + '\', '')
    $bad += $rel
    Write-Host ("FAIL " + $rel) -ForegroundColor Red
    ($out -split "`n" | Where-Object { $_ -match 'SyntaxError|Unexpected' } | Select-Object -First 2) |
      ForEach-Object { Write-Host ("   " + $_.Trim()) }
  }
}

Write-Host ""
if ($bad.Count -eq 0) {
  Write-Host ("语法检查：{0} 个文件，全部通过" -f $files.Count) -ForegroundColor Green
} else {
  Write-Host ("语法检查：{0} 个文件，失败 {1} 个" -f $files.Count, $bad.Count) -ForegroundColor Red
  $bad | ForEach-Object { Write-Host ("   " + $_) -ForegroundColor Red }
}
exit $bad.Count