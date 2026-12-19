param(
  [Parameter(Mandatory=$true)][string]$In,
  [Parameter(Mandatory=$true)][string]$Out
)
$ErrorActionPreference = 'Stop'
$word = $null
$doc = $null
try {
  $word = New-Object -ComObject Word.Application
  $word.Visible = $false
  $word.DisplayAlerts = 0
  $doc = $word.Documents.Open($In, $false, $true)
  $doc.SaveAs([ref]$Out, [ref]12) # wdFormatXMLDocument
  $doc.Close($false)
  $doc = $null
} finally {
  if ($doc) { $doc.Close($false) }
  if ($word) { $word.Quit() }
}
