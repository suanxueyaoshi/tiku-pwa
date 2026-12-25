$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$vendor = Join-Path $repo 'src/vendor'
$files = @(
  'docx-preview.js',
  'docx-preview-LICENSE',
  'jszip.min.js',
  'jszip-LICENSE',
  'WORD-PREVIEW-VERSIONS.txt'
)
$missing = @($files | Where-Object { -not (Test-Path (Join-Path $vendor $_)) })
if ($missing.Count) {
  throw "缺少本地 Word 预览组件文件：$($missing -join ', ')。这些文件应随项目一起提交，不需要运行时联网下载。"
}
$manifest = Get-Content (Join-Path $vendor 'WORD-PREVIEW-VERSIONS.txt') -Raw
if ($manifest -notmatch '(?m)^docx-preview=0\.4\.1
Write-Host '本地 Word 预览组件文件检查通过：'
Get-FileHash @($files | ForEach-Object { Join-Path $vendor $_ }) -Algorithm SHA256 |
  Select-Object Path, Hash | Format-Table -AutoSize
Write-Host 'docx-preview 0.4.1（Apache-2.0）；JSZip 3.10.1（MIT/GPL-3.0 双许可）。'
 -or $manifest -notmatch '(?m)^jszip=3\.10\.1
Write-Host '本地 Word 预览组件文件检查通过：'
Get-FileHash @($files | ForEach-Object { Join-Path $vendor $_ }) -Algorithm SHA256 |
  Select-Object Path, Hash | Format-Table -AutoSize
Write-Host 'docx-preview 0.4.1（Apache-2.0）；JSZip 3.10.1（MIT/GPL-3.0 双许可）。'
) {
  throw '本地预览组件版本清单不符合固定版本要求。'
}
Write-Host '本地 Word 预览组件文件检查通过：'
Get-FileHash @($files | ForEach-Object { Join-Path $vendor $_ }) -Algorithm SHA256 |
  Select-Object Path, Hash | Format-Table -AutoSize
Write-Host 'docx-preview 0.4.1（Apache-2.0）；JSZip 3.10.1（MIT/GPL-3.0 双许可）。'
