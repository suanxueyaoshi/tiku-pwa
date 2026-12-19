// 全流程验收：按"真实上一节课"的顺序点一遍
// 每一项都能：勾"过了" / 写一句"哪里不对" / 最后生成报告复制给我
import * as auth from '../modules/auth/index.js';
import { confirmAction } from '../ui/action.js';
import { toast, goScreen } from '../modules/shell/index.js';
import { BUILD } from '../build-info.js';

export const meta = {
  devOnly: true, id: 'walkthrough', title: '全流程验收', group: '开始', badge: '照着点' };

const KEY = 'tiku.walkthrough.v1';

const GROUPS = [
  {
    name: '① 准备（30 秒）',
    who: '用你第一次设的管理员账号',
    items: [
      { id: 'p1', t: '能登录并看到左侧菜单', how: '登录后左侧有：题库、导入、校对、组卷、讲义、电子课本、黑板、试卷微操、作业、学情…', bad: '菜单缺项 / 点了白屏' },
      { id: 'p2', t: '右上角版本号是最新', how: `顶栏版本号应是 ${BUILD.id} 或更新（格式：年月日时分-第几版）`, bad: '还是旧版本 → 见文末"更新不了怎么办"' },
      { id: 'p3', t: '界面不卡、不闪', how: '切几个页面看有没有空白或闪烁', bad: '某页白屏（记下是哪一页）' },
    ],
  },
  {
    name: '② 导题（最费时间的一步）',
    who: '「导入」→ 选一个 .docx 卷子',
    items: [
      { id: 'i1', t: '能选中文件并解析', how: '选卷子后显示：题数 / 答案 / 公式已转 / 仍读不出', bad: '一直转圈 / 报错' },
      { id: 'i2', t: '题目切分是对的', how: '点进校对，题目数量和你印象里的差不多（少一两题正常）', bad: '整段变成一道题 / 切得乱七八糟' },
      { id: 'i3', t: '公式能显示', how: '校对页里的公式是"正常的数学样子"，不是 \\frac 这种源码', bad: '看到 \\frac{1}{2} 这种原文' },
      { id: 'i4', t: '原文档能下载回看', how: '校对页顶部「看原文档」→ 能下载到原文件', bad: '下载不了 / 是空的' },
    ],
  },
  {
    name: '③ 校对（决定题库质量）',
    who: '「校对」→ 逐题看',
    items: [
      { id: 'c1', t: '差异标红能看到', how: '左边「原文」里，解析丢了的内容应该是红字', bad: '没有红色 / 满屏红' },
      { id: 'c2', t: '自动检查有用', how: '点「批量快速过」→ 只列出有问题的题', bad: '全都要人工看' },
      { id: 'c3', t: '年级/来源能选', how: '每道题上方有「年级」「来源」下拉', bad: '没有下拉' },
      { id: 'c4', t: '批量填答案', how: '答案没自动识别时，点「批量填答案」→ 贴「1 B / 2 A」→ 回填到对应题', bad: '贴进去没反应' },
      { id: 'c5', t: '材料题能标记（语文/英语才需要）', how: '点「标为材料题」→ 填小题数 → 显示"第 N 小题"', bad: '点了没反应' },
    ],
  },
  {
    name: '④ 题库（找得到、管得住）',
    who: '「题库」',
    items: [
      { id: 'b1', t: '能按年级/来源/批次筛', how: '顶部三个下拉随便选一个 → 列表变少', bad: '选了没变化' },
      { id: 'b2', t: '能按知识点筛', how: '点「全部知识点」→ 首次会问"要铺一套吗"→ 确定 → 下拉有内容', bad: '下拉是空的 / 报错' },
      { id: 'b3', t: '能编辑题目并挂知识点', how: '编辑任意一题 → 「选择知识点」勾两个 → 保存 → 列表出现知识点标签', bad: '保存后标签没出现' },
      { id: 'b4', t: '能停用/恢复', how: '某行点「停用」→ 该行出现"已停用"标签 → 点「恢复」', bad: '点了没反应' },
      { id: 'b5', t: '能整批撤回', how: '顶部「最近导入的批次」→ 点「整批撤回」→ 题进了回收站', bad: '没有批次卡 / 撤回报错' },
    ],
  },
  {
    name: '⑤ 组卷 + 出 Word',
    who: '「组卷」',
    items: [
      { id: 'x1', t: '能选题篮组卷', how: '题库里加几道进选题篮 → 组卷「用选题篮组卷」', bad: '按钮灰的 / 生成失败' },
      { id: 'x2', t: '能按知识点抽题', how: '「按知识点抽题」→ 选序号 → 填数量 → 生成', bad: '抽不到题 / 数量不对' },
      { id: 'x3', t: '导出的 Word 能打开', how: '「导出 Word」→ 双击打开 → 题干/选项/公式在', bad: '打不开 / 公式是乱的' },
      { id: 'x4', t: '材料题只印一次', how: '材料题导出后，同一篇材料只出现一次', bad: '每道小题都重复一遍材料' },
    ],
  },
  {
    name: '⑥ 上课（黑板 + 讲评）',
    who: '「电子黑板」「试卷微操」',
    items: [
      { id: 'k1', t: '黑板能写能擦', how: '写几笔 → 点橡皮按住划过 → 笔迹消失', bad: '橡皮擦不掉' },
      { id: 'k2', t: '黑板能贴截图', how: '截图后 Ctrl+V → 图铺上去 → 能在图上圈画', bad: '粘贴没反应' },
      { id: 'k3', t: '黑板笔迹刷新后还在', how: '写几笔 → F5 → 还在', bad: '刷新后没了' },
      { id: 'k4', t: '试卷微操能遮答案', how: '进「试卷微操」→ 选卷 → 答案默认藏着 → 点「显示答案」', bad: '答案直接露出来' },
      { id: 'k5', t: '一键上黑板', how: '试卷微操某题 → 「在黑板上讲这题」→ 跳到黑板且题目在上面', bad: '跳过去是空的' },
    ],
  },
  {
    name: '⑦ 作业（老师布置 → 学生做）',
    who: '「作业」→ 布置；再切学生',
    items: [
      { id: 'a1', t: '老师能布置作业', how: '选卷子 → 选班 → 确定 → 列表出现一份', bad: '布置失败' },
      { id: 'a2', t: '学生能看到', how: '退出 → 学生入口（8 位班级码 + 点自己名字）→ 「作业」里能看到那份', bad: '看不到 / 提示没班' },
      { id: 'a3', t: '学生能做完并当场出分', how: '「开始做」→ 答几题 → 交作业 → 显示 X/Y 分', bad: '交不了 / 分数明显不对' },
      { id: 'a4', t: '老师能看到上交情况', how: '切回老师 → 「作业」→ 看上交情况 → 应显示该学生和分数', bad: '看不到记录' },
    ],
  },
  {
    name: '⑧ 学情（看得懂才有用）',
    who: '「学情看板」',
    items: [
      { id: 's1', t: '总览数字对得上', how: '作答次数 / 学生数 / 平均分 与刚才做的相符', bad: '数字明显不对' },
      { id: 's2', t: '最弱知识点有内容', how: '题目挂了知识点的话，这里应出现条目', bad: '显示"还没有数据"' },
      { id: 's3', t: '按学生表能看', how: '每人一行，平均分/得分率/错题数', bad: '空表' },
    ],
  },
  {
    name: '⑨ 备份 + 装桌面（收尾）',
    who: '「备份与恢复」「装桌面」',
    items: [
      { id: 'z1', t: '能导出备份', how: '「备份与恢复」→ 导出 → 浏览器下载一个包', bad: '下载失败' },
      { id: 'z2', t: '装桌面能装', how: '「装桌面」→ 状态表「能弹安装提示：可以」→ 点安装', bad: '显示暂不可用（见说明）' },
      { id: 'z3', t: '断网能打开', how: '关掉网络 → 从桌面图标打开 → 还能看到界面', bad: '打不开或白屏' },
    ],
  },
];

const load = () => {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '{}'); } catch { return {}; }
};
const save = (s) => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* 忽略 */ } };

export async function render(el) {
  const s = await auth.session();
  if (!s) { await goScreen('login'); return; }

  const state = load();          // { [id]: true } + notes
  const notes = state.__notes ?? {};
  const all = GROUPS.flatMap((g) => g.items);
  const done = () => all.filter((i) => state[i.id]).length;

  el.innerHTML = `
    <div class="row" style="margin-bottom:10px">
      <h1 class="h1" style="margin:0">全流程验收</h1>
      <span class="badge" data-done>0</span>
      <span style="color:var(--ink-3);font-size:var(--f-sm)">/ ${all.length} 项</span>
      <span class="spacer"></span>
      <button class="btn" data-reset>重新开始</button>
      <button class="btn btn-primary" data-report>生成报告</button>
    </div>

    <div class="card">
      <div class="bar"><i data-bar style="width:0%"></i></div>
      <p style="color:var(--ink-3);font-size:var(--f-xs);margin:8px 0 0">
        照着做一遍，不顺手就在右边写一句。全部做完点「生成报告」，复制给我，我按报告修。
        <b>勾选和备注都存在本机</b>，关掉再回来还在。
      </p>
    </div>

    ${GROUPS.map((g) => `
      <div class="card">
        <div class="row" style="margin-bottom:8px">
          <h2 style="margin:0">${g.name}</h2>
          <span class="badge">${g.who}</span>
        </div>
        <table>
          <thead><tr><th style="width:52px">过了</th><th style="width:30%">做什么</th><th style="width:34%">怎么点</th><th>哪里不对（写一句）</th></tr></thead>
          <tbody>
          ${g.items.map((i) => `<tr>
            <td><input type="checkbox" data-check="${i.id}" ${state[i.id] ? 'checked' : ''}></td>
            <td>${i.t}</td>
            <td style="color:var(--ink-2);font-size:var(--f-sm)">${i.how}</td>
            <td><input data-note="${i.id}" value="${String(notes[i.id] ?? '').replace(/"/g, '&quot;')}"
                 placeholder="不对的话写这里（比如：点橡皮没反应）"
                 style="width:100%;padding:6px 8px;border:1px solid var(--line);border-radius:8px;font:inherit;font-size:var(--f-xs)"></td>
          </tr>`).join('')}
          </tbody>
        </table>
      </div>`).join('')}

    <div class="card">
      <div class="row"><button class="btn btn-primary" data-report2>生成报告（可复制）</button>
        <span style="color:var(--ink-3);font-size:var(--f-xs)">全选复制，粘贴给我或存成文件</span></div>
      <pre data-out style="display:none;margin:12px 0 0;white-space:pre-wrap;background:var(--line-soft);padding:12px;border-radius:10px;font-size:var(--f-xs)"></pre>
    </div>`;

  const paint = () => {
    const n = done();
    el.querySelector('[data-done]').textContent = n;
    el.querySelector('[data-bar]').style.width = `${Math.round((n / all.length) * 100)}%`;
  };

  el.querySelectorAll('[data-check]').forEach((box) => box.addEventListener('change', () => {
    state[box.dataset.check] = box.checked;
    state.__notes = notes;
    save(state);
    paint();
  }));

  el.querySelectorAll('[data-note]').forEach((inp) => inp.addEventListener('input', () => {
    notes[inp.dataset.note] = inp.value;
    state.__notes = notes;
    save(state);
  }));

  el.querySelector('[data-reset]').addEventListener('click', async () => {
    if (!(await confirmAction('清掉所有勾选和备注，重新开始？', { title: '重新开始', okText: '清空' }))) return;
    save({});
    render(el);
  });

  const makeReport = () => {
    const bad = all.filter((i) => !state[i.id] || notes[i.id]);
    const lines = [
      `提库 · 全流程验收报告`,
      `时间：${new Date().toLocaleString('zh-CN')}`,
      `通过：${done()} / ${all.length}`,
      `有问题或没过的：${bad.length} 项`,
      '',
    ];
    for (const g of GROUPS) {
      const rows = g.items.filter((i) => !state[i.id] || notes[i.id]);
      if (!rows.length) continue;
      lines.push(`【${g.name}】`);
      for (const i of rows) {
        lines.push(`  ${state[i.id] ? '△' : '✗'} ${i.t}`);
        lines.push(`     怎么点的：${i.how}`);
        if (notes[i.id]) lines.push(`     问题：${notes[i.id]}`);
        else lines.push(`     可能原因：${i.bad}`);
      }
      lines.push('');
    }
    if (!bad.length) lines.push('全部通过 ✅');
    return lines.join('\n');
  };

  const showReport = () => {
    const out = el.querySelector('[data-out]');
    out.style.display = 'block';
    out.textContent = makeReport();
    out.scrollIntoView({ behavior: 'smooth', block: 'center' });
    toast('报告已生成，全选复制发我');
  };
  el.querySelector('[data-report]').addEventListener('click', showReport);
  el.querySelector('[data-report2]').addEventListener('click', showReport);

  paint();
}
