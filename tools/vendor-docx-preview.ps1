$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$temp = Join-Path $env:TEMP ('tiku-docx-preview-vendor-' + [guid]::NewGuid().ToString('N'))
$docxDir = Join-Path $temp 'docx'
$zipDir = Join-Path $temp 'jszip'
$vendor = Join-Path $repo 'src/vendor'
New-Item -ItemType Directory -Force -Path $docxDir, $zipDir, $vendor | Out-Null
$targets = @('docx-preview.js', 'docx-preview.css', 'jszip.min.js', 'docx-preview-LICENSE', 'jszip-LICENSE') | ForEach-Object { Join-Path $vendor $_ }
if ($targets | Where-Object { Test-Path $_ }) { throw 'src/vendor 中已有同名文件；为避免覆盖，脚本已停止。请先核对现有文件。' }

try {
  Write-Host '下载固定版本的 Word 页面预览组件…'
  npm pack docx-preview@0.4.1 --pack-destination $temp | Out-Null
  if ($LASTEXITCODE -ne 0) { throw '下载 docx-preview 失败；没有改动项目文件。' }
  npm pack jszip@3.10.1 --pack-destination $temp | Out-Null
  if ($LASTEXITCODE -ne 0) { throw '下载 JSZip 失败；没有改动项目文件。' }

  $docxArchive = Get-ChildItem $temp -Filter 'docx-preview-0.4.1.tgz' | Select-Object -First 1
  $zipArchive = Get-ChildItem $temp -Filter 'jszip-3.10.1.tgz' | Select-Object -First 1
  if (-not $docxArchive -or -not $zipArchive) { throw '没有找到下载的组件压缩包。' }
  tar -xzf $docxArchive.FullName -C $docxDir
  if ($LASTEXITCODE -ne 0) { throw '解压 docx-preview 失败。' }
  tar -xzf $zipArchive.FullName -C $zipDir
  if ($LASTEXITCODE -ne 0) { throw '解压 JSZip 失败。' }

  $docxJs = Join-Path $docxDir 'package/dist/docx-preview.js'
  $docxCss = Join-Path $docxDir 'package/dist/docx-preview.css'
  $zipJs = Join-Path $zipDir 'package/dist/jszip.min.js'
  foreach ($file in @($docxJs, $docxCss, $zipJs)) {
    if (-not (Test-Path $file)) { throw "组件文件缺失：$file；没有覆盖任何现有文件。" }
  }

  Copy-Item $docxJs (Join-Path $vendor 'docx-preview.js') -Force
  Copy-Item $docxCss (Join-Path $vendor 'docx-preview.css') -Force
  Copy-Item $zipJs (Join-Path $vendor 'jszip.min.js') -Force
  Copy-Item (Join-Path $docxDir 'package/LICENSE') (Join-Path $vendor 'docx-preview-LICENSE') -Force
  $zipLicense = Get-ChildItem (Join-Path $zipDir 'package') -Filter 'LICENSE*' | Select-Object -First 1
  if ($zipLicense) { Copy-Item $zipLicense.FullName (Join-Path $vendor 'jszip-LICENSE') -Force }

  Write-Host 'Word 预览组件已准备好：'
  Get-FileHash (Join-Path $vendor 'docx-preview.js'), (Join-Path $vendor 'docx-preview.css'), (Join-Path $vendor 'jszip.min.js') -Algorithm SHA256 |
    Select-Object Path, Hash | Format-Table -AutoSize
  Write-Host '固定版本：docx-preview 0.4.1（Apache-2.0）；JSZip 3.10.1。'
} finally {
  if (Test-Path $temp) { Remove-Item $temp -Recurse -Force -ErrorAction SilentlyContinue }
}
