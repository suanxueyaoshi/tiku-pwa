# 读 status.json，生成一张自包含的 进度看板.html（双击即可看，不联网、不装软件）
# 用法：pwsh -File tools\build-status.ps1
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$jsonPath = Join-Path $root 'status.json'
$outPath  = Join-Path $root '进度看板.html'

$s = [IO.File]::ReadAllText($jsonPath, [Text.Encoding]::UTF8) | ConvertFrom-Json

$milestones = @('需求冻结', '人话版', '技术版', '开发中', '已验收')
$filled = @{ todo = 1; spec = 2; tech = 3; dev = 4; done = 5 }

$rows = New-Object System.Text.StringBuilder
$totalDots = 0
$totalFilled = 0

$batches = $s.rooms | Group-Object batch | Sort-Object { [int]$_.Name }
foreach ($b in $batches) {
    $head = "批 $($b.Name) · $($b.Group[0].batchName)"
    [void]$rows.AppendLine("<tr class='grp'><td colspan='7'>$head</td></tr>")
    foreach ($r in $b.Group) {
        $n = $filled[$r.state]
        if (-not $n) { $n = 1 }
        $totalDots += 5
        $totalFilled += $n
        $dots = New-Object System.Text.StringBuilder
        for ($i = 1; $i -le 5; $i++) {
            $cls = if ($i -le $n) { 'on' } else { 'off' }
            $tip = $milestones[$i - 1]
            [void]$dots.Append("<span class='dot $cls' title='$tip'></span>")
        }
        [void]$rows.AppendLine("<tr><td class='id'>$($r.id)</td><td class='nm'>$($r.label)</td><td class='dt'>$($dots.ToString())</td></tr>")
    }
}

$pct = [math]::Round(100.0 * $totalFilled / $totalDots, 0)

$stageHtml = New-Object System.Text.StringBuilder
foreach ($st in $s.stages) {
    [void]$stageHtml.AppendLine("<div class='stage $($st.state)'><div class='st-name'>$($st.name)</div><div class='st-detail'>$($st.detail)</div></div>")
}

$nextHtml = ($s.next | ForEach-Object { "<li>$_</li>" }) -join "`n"
$blockHtml = ($s.blockers | ForEach-Object { "<li>$_</li>" }) -join "`n"

$html = @"
<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>提库 PWA · 进度看板</title>
<style>
  :root { --ink:#1c1f23; --muted:#6b7280; --line:#e5e7eb; --ok:#16a34a; --now:#d97706; --off:#d1d5db; --bg:#f7f8fa; }
  * { box-sizing: border-box; }
  body { margin:0; padding:32px 20px 64px; background:var(--bg); color:var(--ink);
         font:15px/1.7 "Microsoft YaHei","PingFang SC",system-ui,sans-serif; }
  .wrap { max-width:880px; margin:0 auto; }
  h1 { font-size:22px; margin:0 0 4px; }
  .sub { color:var(--muted); font-size:13px; margin-bottom:22px; }
  .card { background:#fff; border:1px solid var(--line); border-radius:12px; padding:20px 22px; margin-bottom:16px; }
  .big { font-size:15px; }
  .big b { font-size:26px; color:var(--ok); }
  .bar { height:10px; background:#eef0f3; border-radius:99px; overflow:hidden; margin:10px 0 6px; }
  .bar > i { display:block; height:100%; background:linear-gradient(90deg,#34d399,#16a34a); width:$pct%; }
  .stages { display:grid; grid-template-columns:repeat(3,1fr); gap:10px; }
  .stage { border:1px solid var(--line); border-radius:10px; padding:12px 14px; background:#fff; }
  .stage.done { border-color:#bbf7d0; background:#f0fdf4; }
  .stage.active { border-color:#fcd34d; background:#fffbeb; }
  .st-name { font-weight:700; margin-bottom:2px; }
  .stage.done .st-name { color:var(--ok); }
  .stage.active .st-name { color:var(--now); }
  .st-detail { color:var(--muted); font-size:12.5px; }
  table { width:100%; border-collapse:collapse; font-size:14px; }
  td { padding:6px 8px; border-bottom:1px solid #f1f2f4; vertical-align:middle; }
  tr.grp td { padding-top:14px; font-weight:700; color:var(--muted); font-size:12.5px; letter-spacing:.4px; border-bottom:none; }
  td.id { color:var(--muted); font-family:Consolas,monospace; font-size:12.5px; width:110px; }
  td.nm { width:130px; }
  .dot { display:inline-block; width:11px; height:11px; border-radius:50%; margin-right:5px; background:var(--off); }
  .dot.on { background:var(--ok); }
  .legend { color:var(--muted); font-size:12.5px; margin-top:10px; }
  ul { margin:8px 0 0 18px; padding:0; }
  li { margin:3px 0; }
  .warn { border-color:#fde68a; background:#fffbeb; }
  .now { font-weight:700; }
</style></head><body><div class="wrap">
  <h1>$($s.meta.project) · 进度看板</h1>
  <div class="sub">版本 $($s.meta.version) ｜ 更新于 $($s.meta.updatedAt)</div>

  <div class="card">
    <div class="big">现在这一步：<span class="now">$($s.meta.step)</span></div>
    <div class="bar"><i></i></div>
    <div class="sub" style="margin:0">总体完成度 <b>$pct%</b>（按 30 间房 × 5 个里程碑算：需求冻结 → 人话版 → 技术版 → 开发 → 验收）</div>
  </div>

  <div class="stages">$($stageHtml.ToString())</div>

  <div class="card" style="margin-top:16px">
    <div style="font-weight:700;margin-bottom:6px">30 间房的状态</div>
    <table>$($rows.ToString())</table>
    <div class="legend">● 绿点 = 已完成的里程碑（从左到右：需求冻结 / 人话版 / 技术版 / 开发中 / 已验收）。鼠标停在点上能看名字。</div>
  </div>

  <div class="card">
    <div style="font-weight:700">接下来的三步</div>
    <ul>$nextHtml</ul>
  </div>

  <div class="card warn">
    <div style="font-weight:700">卡点 / 风险</div>
    <ul>$blockHtml</ul>
  </div>
</div></body></html>
"@

[IO.File]::WriteAllText($outPath, $html, (New-Object Text.UTF8Encoding($false)))
Write-Output "generated: $outPath"
Write-Output "progress: $pct%  ($totalFilled/$totalDots milestones)"
