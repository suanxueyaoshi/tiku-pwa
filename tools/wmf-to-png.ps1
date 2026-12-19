param(
  [Parameter(Mandatory=$true)][string]$In,
  [Parameter(Mandatory=$true)][string]$Out
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$mf = [System.Drawing.Imaging.Metafile]::new($In)
try {
  $w = [Math]::Max([int]$mf.Width, 1)
  $h = [Math]::Max([int]$mf.Height, 1)
  # WMF 的 Width/Height 可能过小；太小才放大，正常尺寸按原样渲染
  $scale = if ($w -lt 200 -or $h -lt 60) { 4 } else { 1 }
  $bmp = [System.Drawing.Bitmap]::new([int]($w * $scale), [int]($h * $scale))
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.Clear([System.Drawing.Color]::White)
  $g.DrawImage($mf, 0, 0, [int]($w * $scale), [int]($h * $scale))
  $bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose()
  $bmp.Dispose()
} finally {
  $mf.Dispose()
}
