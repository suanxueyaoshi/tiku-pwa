// 校对页左右双轨守卫：左侧原卷切图放大可看细节，右侧一张入库样式的题面、点字直接改，
// 重裁只改呈现用的切图，绝不动题干文字、不绕过人工确认闸门。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const proofSrc = readFileSync(new URL('../src/screens/proof.js', import.meta.url), 'utf8');
const importSrc = readFileSync(new URL('../src/screens/import.js', import.meta.url), 'utf8');
const toolbarSrc = readFileSync(new URL('../src/screens/proof/toolbar.js', import.meta.url), 'utf8');
const sourcePageSrc = readFileSync(new URL('../src/screens/proof/source-page.js', import.meta.url), 'utf8');
const dialogsSrc = readFileSync(new URL('../src/screens/proof/dialogs.js', import.meta.url), 'utf8');
const regionsSrc = readFileSync(new URL('../src/modules/ocr/regions.js', import.meta.url), 'utf8');
const paperSrc = readFileSync(new URL('../src/screens/paper.js', import.meta.url), 'utf8');
const cssSrc = readFileSync(new URL('../src/ui/app.css', import.meta.url), 'utf8');
let pass = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); console.log('  ✓ ' + msg); pass += 1; };

console.log('校对页左右双轨原卷切图守卫');
ok(/sourceMappedPagesOf/.test(proofSrc) && /new Set\([\s\S]{0,80}sourceMappedPagesOf\(d\)/.test(proofSrc), 'PDF/图片原件页标记与原页预览共用页码过滤及单页回退规则');

ok(/class="proof-unified"/.test(proofSrc), '左右双轨在同一容器内');
const start = proofSrc.indexOf('<div class="proof-unified">');
const block = start >= 0 ? proofSrc.slice(start, start + 1200) : '';
const cropAt = block.indexOf('class="pu-left" data-source-crop-slot');
const rightAt = block.indexOf('class="pu-right"');
ok(cropAt >= 0 && rightAt > cropAt, '左边是原卷切图栏，右边是可入库题目栏');
ok(block.indexOf('class="pu-surface" data-preview') > cropAt, '右侧只有一张题面显示面，不再复制一份可改文字');
ok(!/data-left|class="pu-text"|class="pu-sep"/.test(proofSrc), '旧的「可改文字 / 实时预览」两块与分隔条已移除');
ok(!/class="proof-split"/.test(proofSrc), '旧的「切出文字 vs 入库预览」左右两栏已移除');
ok(/\.proof-unified\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*44%\)/.test(cssSrc), '左右分栏按左窄右宽排布');
ok(/\.proof-unified\.no-crop\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*58%\)/.test(cssSrc), 'Word 等没有裁切图时仍保留原件左栏，并为原件预览留出空间');
ok(/\.pu-surface \.proof-field[^}]*cursor:\s*text/.test(cssSrc), '右侧题面直接点字就能改');

ok(/data-source-crop-zoom-btn/.test(proofSrc) && /data-source-crop-zoom/.test(proofSrc), '切图有放大入口（点图 + 按钮）');
ok(/zoomable:\s*true/.test(proofSrc), '切图放大走可缩放模式——能凑近看笔画细节');
ok(/data-z="\+"|data-z='\+'/.test(dialogsSrc) && /Math\.min\(5, scale/.test(dialogsSrc), '放大对话框支持 5 级缩放与拖动');
ok(/\.pu-crop-figure img[^}]*max-height:\s*560px/.test(cssSrc), '左栏切图放大显示（不再缩成 130px 缩略图）');

ok(/function paintPreview\(\)/.test(proofSrc), '右侧题面只有一份渲染出口');
ok(/pv\.querySelectorAll\('\[data-slot\]'\)/.test(proofSrc) && /startEdit\(fresh\)/.test(proofSrc), '题面上的题干/选项/答案/解析都能就地改');
ok(/const commit = \(\) => \{ key\[field\] = readEditable\(ta\); paintPreview\(\); \}/.test(proofSrc), '改完失焦立刻按入库样子重画这一面');
ok(/node\.appendChild\(hint\)/.test(proofSrc) && /toEditableHtml\(raw\)/.test(proofSrc), '编辑中就显示渲染后的样子，不露源码也不另开预览栏');

ok(/data-source-crop-recrop/.test(proofSrc), '有「回原卷重新裁切」按钮');
ok(/recropSourceForDraft\(d\)/.test(proofSrc), '按钮调到重裁函数');
ok(/sourceCrop:\s*shot\.image/.test(proofSrc) && /bbox:\s*shot\.box/.test(proofSrc), '重裁结果写回草稿的切图与版面框');
ok(/proof\.update\(d\.id/.test(proofSrc), '重裁走人工确认前的草稿更新，不直接写正式题库');
ok(!/if \(!shot\) return;[\s\S]{0,40}approve/.test(proofSrc), '取消重裁不触发入库');

ok(/export async function recropSourceForDraft/.test(sourcePageSrc), '重裁函数复用原文凭证通道');
ok(/openCropImage\(pageSrc/.test(sourcePageSrc) && /initialBox:\s*box/.test(sourcePageSrc), '重裁沿用讲评页按图切题的框选组件与原框');
ok(/cleanCrop\(r\.dataUrl\)/.test(sourcePageSrc), '重裁结果用讲评页同一套画质处理');
ok(/export async function cleanCrop/.test(regionsSrc) && /cleanCrop/.test(paperSrc), 'cleanCrop 提取为公共函数，讲评页与校对页共用');

ok(/只改呈现用的切图，题干文字不会被改动/.test(sourcePageSrc) && /只改呈现用的切图，不动题干文字/.test(proofSrc), '重裁明写只改图、不动文字轨');


// 原件按需展开：不应每切换一道题就默认加载整份原卷。
ok(/if \(!d\?\.sourceCrop\)[\s\S]{0,900}data-open-original-source/.test(proofSrc), '没有切图时先显示本题原件状态，不默认铺开整份原卷');
ok(/data-open-original-source[\s\S]{0,180}mountOriginalSourcePanel\(root, d\)/.test(proofSrc), '只有老师主动点击时才展开原件页面');
ok(/data-close-original-source/.test(proofSrc), '按需打开的原件预览可以收起');
const cropCardStart = proofSrc.indexOf('function mountSourceCropCard');
const cropCardEnd = proofSrc.indexOf('\n  }', cropCardStart);
const cropCard = proofSrc.slice(cropCardStart, cropCardEnd);
// 允许在老师主动点击「打开本题原件页面」的事件回调里调用；不允许自动直接调用。
const directOriginalCalls = cropCard.split('\n').filter((line, i, lines) => (
  /mountOriginalSourcePanel\(root, d\);/.test(line)
  && !/=>\s*\{/.test(line)
  && !/=>\s*\{/.test(lines[i - 1] ?? '')
  && !/addEventListener\([^\n]*$/.test(lines[i - 1] ?? '')
));
ok(directOriginalCalls.length === 0, '有逐题切图时不再自动附带整份原件预览');

ok(/countEntry\('file'\)/.test(importSrc) && /countEntry\('json'\)/.test(importSrc) && /countEntry\('answer'\)/.test(importSrc) && /countEntry\('new'\)/.test(importSrc), '首屏四个主要录题入口都记录使用次数');
ok(/pending\.length >= 500/.test(proofSrc) && /先分批处理/.test(proofSrc), '待校对达到500条读取上限时阻止不完整的批量清空');
ok(/const hasConfirmedLocation = mapping\.state === 'confirmed'/.test(proofSrc) && /题目位置待定位/.test(proofSrc), '原件存在但题目位置未确认时不会显示为已完成');
ok(proofSrc.includes('batchNeedsLocation ? `待定位 ${batchNeedsLocation}`'), '批次统计单独显示真实待定位数量');
ok(/mappingSummary \?/.test(proofSrc), '没有待定位/缺原件问题时不显示空的提醒项目');

// A 批录题入口、原件说明和危险操作守卫
ok(/json:\s*'已有题卡（JSON \/ OCR）'/.test(importSrc), '入口统计给 JSON/OCR 入口配置了可读名称');
ok(/ai:\s*'AI 辅助整理'/.test(importSrc), '入口统计给 AI 入口配置了可读名称');
ok(!/data-entry-clear/.test(importSrc), '入口使用统计不再提供一键清空，保留本机历史');
ok(/首次打开显示整份 Word 原件/.test(proofSrc) && /标记本题页码并保存后/.test(proofSrc), 'Word 原件说明首次显示全文、确认页码后筛选');
ok(/page\.hidden = !showAllPages && !selected/.test(sourcePageSrc), '已标记本题页后 Word 预览默认只显示对应页面');
ok(/class="pu-source-empty"/.test(proofSrc) && /\.pu-source-empty\s*\{/.test(cssSrc), '没有切图时的原件状态卡片有独立样式');
ok(/proof-danger-tools/.test(toolbarSrc) && /data-wipe/.test(toolbarSrc), '清空待校对已移入危险操作区');
ok(/data-clear disabled/.test(toolbarSrc), '永久删除已处理历史在500条读取上限修复前保持关闭');
ok(toolbarSrc.indexOf('data-drop-old') > toolbarSrc.indexOf('proof-danger-tools') && toolbarSrc.indexOf('data-drop-old') < toolbarSrc.indexOf('data-risk-row'), '更早批次清理只放在危险操作区');
console.log(`\n${pass} 项通过`);
